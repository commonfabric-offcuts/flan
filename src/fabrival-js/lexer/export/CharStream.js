import { FabrivalArgumentError } from '@this/error';

import { IntfLocator } from '#p/IntfLocator';
import { LineColumnLocator } from '#p/LineColumnLocator';
import { MinimalLocator } from '#p/MinimalLocator';

/**
 * A character stream over the text being parsed, shared by the tokenizers and
 * the parser. It is a plain character source with no knowledge of the
 * grammar: what is whitespace, a comment, or a token is the tokenizers'
 * business.
 *
 * The stream reads from a **chunk source**, an iterator of strings which
 * delivers the text incrementally (as a pipe, a socket, or a file read in
 * chunks would), and it keeps only a bounded buffer: characters are consumed in
 * order; lookahead is bounded, to {@link CharStream.MAX_LOOKAHEAD} characters
 * past the current position; rewinding is only to a live {@link
 * CharStream.Mark}; and when it pulls the next chunk, the buffer lets go of the
 * text before the oldest live mark, the start of the current token (see
 * {@link #startToken}), and the current position, so memory is bounded by a
 * chunk plus the longest span between a mark and its use or the longest
 * token. There is no access to the text as a whole and no seeking to an
 * arbitrary position.
 *
 * **Positions, not locations.** While reading, the stream tracks only the
 * absolute position (in UTF-16 code units from the start of the text); it
 * counts no lines or columns. A syntax error's location is worked out when the
 * error is made, from a position ({@link #locationAt}), by the stream's
 * locator, which is the one thing the `errors` read option chooses:
 *
 * * `located` (the default): the location is the line and column, counted
 *   from the text. For that, the stream's locator keeps the text of the
 *   current top-level value (from the last {@link #beginValue}) that the
 *   buffer lets go of; memory is then bounded by the longest value.
 * * `minimal`: the location has no line or column, and nothing beyond the
 *   buffer is kept.
 *
 * Either way the reading itself is the same code doing the same work, so
 * well-formed text reads at the same speed, and a syntax error has the same
 * message.
 *
 * Marks nest: a mark is used exactly once (`mark.reset()` rewinds to it,
 * `mark.textSince()` reads the text consumed since it, and `mark.release()`
 * lets it go unused), and before any mark taken before it. A mark that is
 * never used pins the buffer from its position onward.
 */
export class CharStream {
  /** @type {Iterator<string>} The chunk source. */
  #source;

  /** @type {?string} The path (or other designation) of the source, if any. */
  #path;

  /** @type {IntfLocator} What turns a position into a line and column. */
  #locator;

  /** @type {string} The buffered text. */
  #buffer = '';

  /** @type {number} The absolute position of the first buffered character. */
  #bufferStart = 0;

  /** @type {number} The current position, as an index into the buffer. */
  #index = 0;

  /** @type {boolean} Whether the source has delivered its last chunk. */
  #exhausted = false;

  /** @type {number} How many marks are live. */
  #markDepth = 0;

  /** @type {number} The position of the oldest live mark, if any. */
  #markFloor = 0;

  /**
   * @type {number} The position at which the current token starts, per
   * {@link #startToken}; `Infinity` before the first token, so that it holds
   * no text.
   */
  #tokenStart = Infinity;

  /**
   * @type {?number} The 0-based index of the current top-level value, or
   * `null` before {@link #beginValue} is first called.
   */
  #valueIndex = null;

  /**
   * Constructs an instance.
   *
   * @param {string|Iterator<string>} source The text, as a string (which
   *   becomes a one-chunk source) or as a chunk source: an iterator, per the
   *   iterator protocol (anything with a `next()` method, such as a generator
   *   object or an iterable's `[Symbol.iterator]()`), whose values are the
   *   chunks of text, each a non-empty string, and whose completion is the end
   *   of the text. An iterable is not accepted as such; pass its iterator.
   * @param {?string} [path] The file path or other designation of the source
   *   (such as `stdin`), carried into syntax errors' locations; `null` if the
   *   source has no name.
   * @param {{ errors?: string }} [options] The read options; see
   *   {@link CharStream.optionsFrom}.
   */
  constructor(source, path = null, options = {}) {
    if (typeof source === 'string') {
      this.#source = ((source === '') ? [] : [source])[Symbol.iterator]();
    } else if ((typeof source?.next) === 'function') {
      this.#source = source;
    } else {
      throw FabrivalArgumentError.mustBeOneOf('source', ['string', 'Iterator<string>']);
    }

    if ((path !== null) && (typeof path !== 'string')) {
      throw FabrivalArgumentError.mustBeOneOf('path', ['string', 'null']);
    }

    const { errors } = CharStream.optionsFrom(options);

    this.#path    = path;
    this.#locator = (errors === 'minimal')
      ? new MinimalLocator()
      : new LineColumnLocator();
  }

  /** @returns {boolean} Whether the stream is at the end of the text. */
  get atEnd() {
    return (this.#index >= this.#buffer.length) && !this.#pull();
  }

  /**
   * @returns {{ path: ?string, line: ?number, column: ?number,
   * valueIndex: ?number }} The location of the current position; see
   * {@link #locationAt}.
   */
  get location() {
    return this.locationAt(this.position);
  }

  /** @returns {?string} The source path, or `null`. */
  get path() {
    return this.#path;
  }

  /**
   * @returns {number} The position at which the current token starts, per
   * {@link #startToken}.
   */
  get tokenStart() {
    return this.#tokenStart;
  }

  /**
   * @returns {number} The current absolute position, in UTF-16 code units
   * from the start of the text.
   */
  get position() {
    return this.#bufferStart + this.#index;
  }

  /**
   * Consumes characters.
   *
   * @param {number} [count] How many characters (UTF-16 code units) to
   *   consume. Default `1`. Consuming past the end stops at the end.
   */
  advance(count = 1) {
    const index = this.#index + count;

    if (index <= this.#buffer.length) {
      this.#index = index;
    } else {
      this.#advanceSlowly(count);
    }
  }

  /**
   * Notes that a top-level value starts at the current position: a parser's
   * document level calls this before each value it reads (after the previous
   * one, before any whitespace or comments ahead of the next). Locations
   * before this point are no longer available, and the locations of syntax
   * errors from here on carry the value's index.
   */
  beginValue() {
    this.#valueIndex = (this.#valueIndex === null) ? 0 : this.#valueIndex + 1;
    this.#locator.beginValue(this.position);
  }

  /**
   * Gets the location of a position, for a syntax error. Asking costs time in
   * proportion to the text between the start of the current value and the
   * position, so it is meant for errors only.
   *
   * @param {number} position The absolute position, at or after the start of
   *   the current value (see {@link #beginValue}) and at or before the current
   *   position.
   * @returns {{ path: ?string, line: ?number, column: ?number,
   *   valueIndex: ?number }} The location, frozen: the source path; the
   *   1-based line and column, per the manual's errors page (lines are
   *   separated by a newline, a carriage return, or the pair, and a column
   *   counts code points), or `null` for both when reading with minimal
   *   errors; and the index of the current value (see {@link #beginValue}),
   *   or `null`.
   */
  locationAt(position) {
    const lineColumn = this.#locator.lineColumnAt(position, this.#buffer);

    return Object.freeze({
      path:       this.#path,
      line:       lineColumn?.line ?? null,
      column:     lineColumn?.column ?? null,
      valueIndex: this.#valueIndex
    });
  }

  /**
   * Takes a mark at the current position. The mark is live until one of its
   * methods (`reset()`, `textSince()`, or `release()`) uses it, which must
   * happen before any mark taken before it is used.
   *
   * @returns {Mark} The mark.
   */
  mark() {
    const position = this.position;

    if (this.#markDepth === 0) {
      this.#markFloor = position;
    }

    this.#markDepth++;

    return new CharStream.Mark(this, position, this.#markDepth);
  }

  /**
   * Consumes a token-sized match of a sticky regex at the current position,
   * if there is one. The stream makes `length` characters available to the
   * regex (or what is left of the text, if less), and no more: it reads no
   * further ahead than the regex might match, so that text which ends right
   * after a token is not waited on for more.
   *
   * @param {RegExp} regex The regex, with the `y` flag.
   * @param {number} length The length of its longest match, at most
   *   {@link CharStream.MAX_LOOKAHEAD}.
   * @returns {?string} The matched text, or `null` if the regex does not
   *   match here (in which case nothing is consumed).
   */
  match(regex, length) {
    CharStream.#checkLookahead(length);
    this.#ensure(length);

    const index = this.#index;

    regex.lastIndex = index;

    if (!regex.test(this.#buffer)) {
      return null;
    }

    this.#index = regex.lastIndex;

    return this.#buffer.slice(index, this.#index);
  }

  /**
   * Peeks at a character at or after the current position, without consuming
   * anything.
   *
   * @param {number} [offset] How far past the current position, a
   *   non-negative integer less than {@link CharStream.MAX_LOOKAHEAD}.
   *   Default `0`.
   * @returns {string} The character (one UTF-16 code unit), or `''` if past
   *   the end.
   */
  peek(offset = 0) {
    const index = this.#index + offset;

    if ((index < this.#buffer.length)
        && (offset >= 0) && (offset < CharStream.MAX_LOOKAHEAD)) {
      return this.#buffer[index];
    }

    CharStream.#checkLookahead(offset + 1);
    this.#ensure(offset + 1);

    return this.#buffer[this.#index + offset] ?? '';
  }

  /**
   * Rewinds to the start of the current token, per {@link #startToken}.
   */
  resetToken() {
    this.#index = this.#tokenStart - this.#bufferStart;
  }

  /**
   * Gets the text from a position through the current position, as the
   * stream keeps it for locating errors: for a parser which, having found an
   * error, must look back at text it has already read to say where. Reading
   * with located errors, any position at or after the start of the current
   * value (see {@link #beginValue}) may be asked for; reading with minimal
   * errors, no text is kept, and the answer is `null`. Asking costs time in
   * proportion to the text kept, so it is meant for errors only.
   *
   * @param {number} position The absolute position, at or after the start of
   *   the current value and at or before the current position.
   * @returns {?string} The text, or `null` when reading with minimal errors.
   */
  retainedTextFrom(position) {
    return this.#locator.textFrom(
      position, this.#buffer.slice(0, this.#index));
  }

  /**
   * Consumes the maximal run of characters at the current position that a
   * run regex matches, returning it. The run may be any length, and may span
   * chunks.
   *
   * @param {RegExp} regex A run regex: one character class (or a single
   *   character) repeated with `*`, with the `y` flag, as in `/[0-9]*\/y`. (So
   *   it always matches, and a run cut by a chunk boundary continues in the
   *   next chunk.)
   * @returns {string} The run, possibly empty.
   */
  scanRun(regex) {
    let result = '';

    for (;;) {
      const start = this.#index;

      regex.lastIndex = start;
      regex.test(this.#buffer);
      this.#index = regex.lastIndex;
      result     += this.#buffer.slice(start, this.#index);

      if ((this.#index < this.#buffer.length) || !this.#pull()) {
        return result;
      }
    }
  }

  /**
   * Consumes the maximal run of characters at the current position that a
   * run regex matches, as {@link #scanRun} does, without returning it.
   *
   * @param {RegExp} regex A run regex, as for {@link #scanRun}.
   */
  skipRun(regex) {
    for (;;) {
      regex.lastIndex = this.#index;
      regex.test(this.#buffer);
      this.#index = regex.lastIndex;

      if ((this.#index < this.#buffer.length) || !this.#pull()) {
        return;
      }
    }
  }

  /**
   * Indicates whether the given literal text is at the current position. The
   * literal must be no longer than {@link CharStream.MAX_LOOKAHEAD}.
   *
   * @param {string} literal The literal.
   * @returns {boolean} `true` iff the text at the current position starts
   *   with `literal`.
   */
  startsWith(literal) {
    CharStream.#checkLookahead(literal.length);
    this.#ensure(literal.length);
    return this.#buffer.startsWith(literal, this.#index);
  }

  /**
   * Notes that a token starts at the current position. A tokenizer calls
   * this as it starts each token; the buffer keeps the text from here until
   * the next call, so that the token's text can be read with
   * {@link #tokenText}, and {@link #resetToken} can rewind to here. (This is
   * what a mark would do, for the one span that every token has, without
   * making a mark per token.)
   */
  startToken() {
    this.#tokenStart = this.#bufferStart + this.#index;
  }

  /**
   * Gets the text from the start of the current token, per
   * {@link #startToken}, to the current position.
   *
   * @returns {string} The text.
   */
  tokenText() {
    const start = this.#tokenStart - this.#bufferStart;

    return this.#buffer.slice(start, this.#index);
  }

  /**
   * Gets how much text is buffered. For unit tests, which check that the
   * buffer stays bounded.
   *
   * @returns {number} The buffered length, in UTF-16 code units.
   */
  _testing_bufferLength() {
    return this.#buffer.length;
  }

  /**
   * Consumes characters across chunks, for {@link #advance} when the buffer
   * does not hold them all.
   *
   * @param {number} count How many characters to consume.
   */
  #advanceSlowly(count) {
    let remaining = count;

    while (remaining > 0) {
      const available = this.#buffer.length - this.#index;

      if ((available === 0) && !this.#pull()) {
        return;
      }

      const step = Math.min(remaining, this.#buffer.length - this.#index);

      this.#index += step;
      remaining   -= step;
    }
  }

  /**
   * Pulls chunks from the source until the buffer holds the given number of
   * characters from the current position, or the source is exhausted.
   *
   * @param {number} count How many characters are wanted.
   */
  #ensure(count) {
    while (((this.#buffer.length - this.#index) < count) && this.#pull()) {
      // The pull is the work.
    }
  }

  /**
   * Pulls the next chunk from the source into the buffer, first letting go of
   * the text that nothing holds (see {@link #trim}).
   *
   * @returns {boolean} `true` if a chunk was pulled, or `false` if the source
   *   is exhausted.
   */
  #pull() {
    if (this.#exhausted) {
      return false;
    }

    const { value: chunk, done } = this.#source.next();

    this.#trim();

    if (done) {
      this.#exhausted = true;
      return false;
    } else if ((typeof chunk !== 'string') || (chunk === '')) {
      throw FabrivalArgumentError.mustBe('chunk', 'non-empty string');
    }

    this.#buffer += chunk;

    return true;
  }

  /**
   * Retires a mark: checks that it is the newest live mark and counts it out.
   * Called only by instances of `Mark`.
   *
   * @param {number} depth The mark's depth, its 1-based place among the live
   *   marks when it was taken.
   */
  #retire(depth) {
    if (depth !== this.#markDepth) {
      throw FabrivalArgumentError.markOutOfOrder();
    }

    this.#markDepth--;
  }

  /**
   * Rewinds to a position, which the buffer holds. Called only by instances
   * of `Mark`.
   *
   * @param {number} position The absolute position.
   */
  #rewind(position) {
    this.#index = position - this.#bufferStart;
  }

  /**
   * Gets the buffered text from an absolute position up to the current
   * position. Called only by instances of `Mark`.
   *
   * @param {number} position The absolute position, at or after the buffer
   *   start.
   * @returns {string} The text.
   */
  #textFrom(position) {
    return this.#buffer.slice(position - this.#bufferStart, this.#index);
  }

  /**
   * Lets go of the buffered text before the oldest live mark, the current
   * token's start, and the current position, handing it to the locator.
   */
  #trim() {
    const marked = (this.#markDepth === 0) ? Infinity : this.#markFloor;
    const floor  = Math.min(this.position, this.#tokenStart, marked);
    const cut    = floor - this.#bufferStart;

    if (cut > 0) {
      this.#locator.discard(this.#buffer.slice(0, cut));
      this.#buffer       = this.#buffer.slice(cut);
      this.#bufferStart  = floor;
      this.#index       -= cut;
    }
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} The values of the `errors` read option. */
  static ERRORS_VALUES = Object.freeze(['located', 'minimal']);

  /**
   * @type {number} How far past the current position {@link #peek} may look,
   * and the longest literal {@link #startsWith} accepts and match {@link
   * #match} may make. Two characters are all the tokenizers and the parser need
   * for the punctuation and comment starts; the longest literal checked is
   * the six-character `base64` marker; the limit leaves some slack.
   */
  static MAX_LOOKAHEAD = 8;

  /**
   * A position in a stream, for rewinding to and for reading the text
   * consumed since. Made only by {@link CharStream#mark}, and used exactly
   * once, by one of its three methods, before any mark taken before it.
   * Like the stream, an instance is a stateful handle (it knows whether it
   * has been used), not a piece of data, so it is not frozen; the
   * tokenizers take one per token, so this matters.
   */
  static Mark = class Mark {
    /** @type {CharStream} The stream. */
    #stream;

    /** @type {number} The absolute position. */
    #position;

    /**
     * @type {number} The 1-based place among the live marks when this one
     * was taken, or `0` once it has been used.
     */
    #depth;

    /**
     * Constructs an instance.
     *
     * @param {CharStream} stream The stream.
     * @param {number} position The absolute position.
     * @param {number} depth The 1-based place among the live marks.
     */
    constructor(stream, position, depth) {
      this.#stream   = stream;
      this.#position = position;
      this.#depth    = depth;
    }

    /**
     * @returns {{ path: ?string, line: ?number, column: ?number,
     * valueIndex: ?number }} The location of the position; see {@link
     * CharStream#locationAt}.
     */
    get location() {
      return this.#stream.locationAt(this.#position);
    }

    /** @returns {number} The absolute position. */
    get position() {
      return this.#position;
    }

    /**
     * Releases this mark without using it. The mark must be live.
     */
    release() {
      this.#use();
    }

    /**
     * Rewinds the stream to this mark, releasing it. The mark must be live.
     */
    reset() {
      this.#use();
      this.#stream.#rewind(this.#position);
    }

    /**
     * Gets the text the stream has consumed since this mark, releasing it. The
     * mark must be live.
     *
     * @returns {string} The text.
     */
    textSince() {
      this.#use();
      return this.#stream.#textFrom(this.#position);
    }

    /**
     * Uses up this mark, which must be live and the newest live mark.
     */
    #use() {
      if (this.#depth === 0) {
        throw FabrivalArgumentError.markNotLive();
      }

      this.#stream.#retire(this.#depth);
      this.#depth = 0;
    }

    static {
      Object.freeze(this);
    }
  };

  /**
   * Validates read options, filling in the defaults. The one option is
   * `errors`, which says what a syntax error carries: `located` (the
   * default) for the line and column where it was found, in its message and
   * as properties, at the cost of keeping the current value's text; or
   * `minimal` for the message alone (and, at a parser's document level, the
   * index of the value being read), keeping nothing. Reading well-formed text
   * is the same either way.
   *
   * @param {{ errors?: string }} options The options.
   * @returns {{ errors: string }} The options, defaults filled in, frozen.
   * @throws {FabrivalArgumentError} Thrown if an option is unknown or has a
   *   bad value.
   */
  static optionsFrom(options) {
    if ((typeof options !== 'object') || (options === null)) {
      throw FabrivalArgumentError.mustBe('options', 'object');
    }

    for (const key of Object.keys(options)) {
      if (key !== 'errors') {
        throw FabrivalArgumentError.unknownOption('options', key);
      }
    }

    const { errors = 'located' } = options;

    if (!CharStream.ERRORS_VALUES.includes(errors)) {
      throw FabrivalArgumentError.mustBeOptionValue(
        'errors', CharStream.ERRORS_VALUES, errors);
    }

    return Object.freeze({ errors });
  }

  /**
   * Checks a lookahead distance against the limit.
   *
   * @param {number} count How many characters past the current position are
   *   being looked at.
   */
  static #checkLookahead(count) {
    if (!Number.isInteger(count) || (count < 1)) {
      throw FabrivalArgumentError.mustBeNonNegativeInteger('offset', count - 1);
    } else if (count > CharStream.MAX_LOOKAHEAD) {
      throw FabrivalArgumentError.mustBeAtMost('offset', CharStream.MAX_LOOKAHEAD - 1, count - 1);
    }
  }

  static {
    Object.freeze(this);
  }
}

/**
 * @typedef {InstanceType<typeof CharStream.Mark>} Mark A mark on a
 * `CharStream`, as {@link CharStream#mark} makes it.
 */
