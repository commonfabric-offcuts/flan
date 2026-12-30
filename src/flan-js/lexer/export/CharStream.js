import { FlanArgError, FlanSyntaxError } from '@this/error';
import { StringUtil } from '@this/util';

import { IntfLocator } from '#p/IntfLocator';
import { LineColumnLocator } from '#p/LineColumnLocator';
import { MinimalLocator } from '#p/MinimalLocator';

/**
 * A character stream over the text being parsed, shared by the tokenizers and
 * the parser. It is a plain character source with no grammar code: the
 * tokenizers decide what is whitespace, a comment, or a token.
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
 * **Long spans.** The text consumed since the oldest live mark or the start of
 * the current token is held as the chunks it arrived in, not joined into the
 * buffer, so that the buffer the scanning methods work on stays about a chunk
 * long however long a token is. A token millions of characters long is then
 * read in time and memory in proportion to its length: each chunk is copied a
 * bounded number of times, and the strings the stream gives out (a run, a
 * token's text) are made of pieces of the chunks rather than of copies of
 * everything held. Rewinding into the held text (to a mark, or to the start
 * of the token) joins it back into the buffer when the result is within
 * `StringUtil.MAX_LENGTH`; when it would be longer, it joins nothing: the
 * held piece rewound into becomes the buffer, and the text after it is read
 * again, piece by piece, before the source is, so no string longer than the
 * limit is made.
 *
 * **Long tokens.** A token's text is a string, and no string is longer than
 * `@this/util`'s `StringUtil.MAX_LENGTH`. The stream throws a syntax error for
 * a token whose text would be longer, located at the token's start, as soon as
 * {@link #scanRun} finds the token that long (or, for a token scanned
 * otherwise, when its text is asked for): so the token's runs and its text, and
 * whatever a tokenizer makes of them (such as a string literal's value, which
 * is never longer than its text), are strings within the limit.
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

  /**
   * @type {number} The longest text this instance makes one string of may
   * be: `StringUtil.MAX_LENGTH` as it was when this instance was made.
   */
  #maxLength = StringUtil.MAX_LENGTH;

  /** @type {string} The buffered text. */
  #buffer = '';

  /** @type {number} The absolute position of the first buffered character. */
  #bufferStart = 0;

  /** @type {number} The current position, as an index into the buffer. */
  #index = 0;

  /**
   * @type {Array<string>} The held text: consumed text just before the
   * buffer that a live mark or the current token still needs, in order, in
   * the pieces it was let out of the buffer in. It runs from
   * {@link #heldStart} to {@link #bufferStart}.
   */
  #held = [];

  /** @type {number} The absolute position of the first held character. */
  #heldStart = 0;

  /**
   * @type {Array<string>} Text to read again before pulling from the source:
   * after a rewind into the held text, the held pieces after the one rewound
   * into and the buffer as it was, as a stack, the next to read last. The
   * text runs from the end of the buffer on; {@link #pull} takes from here
   * first.
   */
  #replay = [];

  /** @type {boolean} Whether the source has delivered its last chunk. */
  #exhausted = false;

  /** @type {*} What the source threw, or `null` if it has thrown nothing. */
  #sourceError = null;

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
   *   (such as `(stdin)`), carried into syntax errors' locations; `null` if the
   *   source has no name.
   * @param {{ errors?: string, origin?: object }} [options] The read
   *   options; see {@link CharStream.optionsFrom}.
   */
  constructor(source, path = null, options = {}) {
    if (typeof source === 'string') {
      this.#source = ((source === '') ? [] : [source])[Symbol.iterator]();
    } else if ((typeof source?.next) === 'function') {
      this.#source = source;
    } else {
      throw FlanArgError.mustBeOneOf('source', ['string', 'Iterator<string>']);
    }

    if ((path !== null) && (typeof path !== 'string')) {
      throw FlanArgError.mustBeOneOf('path', ['string', 'null']);
    }

    const { errors, origin } = CharStream.optionsFrom(options);

    this.#path    = path;
    this.#locator = (errors === 'minimal')
      ? new MinimalLocator()
      : new LineColumnLocator(origin);
  }

  //
  // Instance members
  //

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
   * @returns {*} What the source threw, or `null` if it has thrown nothing. So
   * an error which is this one is not about the text before it.
   */
  get sourceError() {
    return this.#sourceError;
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
   * @returns {number} The earliest absolute position this stream can still
   * rewind to, in UTF-16 code units from the start of the text: the least of
   * the current position, the current token's start, and the oldest live mark.
   */
  get rewindFloor() {
    const marked = (this.#markDepth === 0) ? Infinity : this.#markFloor;

    return Math.min(this.position, this.#tokenStart, marked);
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
   * one, before any whitespace or comments ahead of the next). From here on,
   * locations before this point are not available, and the locations of syntax
   * errors carry the value's index.
   */
  beginValue() {
    this.#valueIndex = (this.#valueIndex === null) ? 0 : this.#valueIndex + 1;
    this.#locator.beginValue(this.position);
  }

  /**
   * Notes that the current token is done with: nothing will read its text or
   * rewind to its start again, so the buffer need no longer keep it. A
   * tokenizer calls this before skipping what precedes the next token
   * (whitespace and comments), so that a long run of those is let go of as it
   * is skipped, as the class header promises, rather than kept with the token
   * before it until the next token starts.
   */
  endToken() {
    this.#tokenStart = Infinity;
  }

  /**
   * Gets the location of a position, for a syntax error. Asking costs time in
   * proportion to the text between the start of the current value and the
   * position, so it is meant for errors only. Asking for many locations in one
   * value goes through that text about once in all.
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
    const lineColumn =
      this.#locator.lineColumnAt(position, [...this.#held, this.#buffer]);

    return Object.freeze({
      path:       this.#path,
      line:       lineColumn?.line ?? null,
      column:     lineColumn?.column ?? null,
      valueIndex: this.#valueIndex
    });
  }

  /**
   * Reads ahead: does some reading, and rewinds to where it began, whether the
   * reading returns or throws. (A mark which something thrown leaves behind,
   * unused, would be in the way of any taken before it.)
   *
   * @template T
   * @param {() => T} read The reading.
   * @returns {T} What `read` returns.
   */
  lookAhead(read) {
    const mark = this.mark();

    try {
      return read();
    } finally {
      mark.reset();
    }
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
   * Consumes a token-sized match of a sticky regex at the current position, if
   * there is one. The stream makes `length` characters available to the regex
   * (or what is left of the text, if less), and no more: it reads no further
   * ahead than the regex might match, so that it does not wait for more text
   * when the text ends right after a token.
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
   * Consumes a match of a sticky regex at the current position, if there is
   * one, made over the text the stream has buffered: unlike {@link #match},
   * the match may be of any length, and the stream reads no further ahead
   * for it, pulling a chunk only if none of the text from the current
   * position is buffered. So the match is at most about a chunk long, and a
   * caller that takes a long stretch of text this way, a piece at a time,
   * holds no more than that at once; the text after the match is still
   * there to be read, by this or anything else.
   *
   * @param {RegExp} regex The regex, with the `y` flag.
   * @returns {?string} The matched text, or `null` if the regex does not
   *   match here (in which case nothing is consumed).
   */
  matchBuffered(regex) {
    if (this.#index >= this.#buffer.length) {
      this.#pull();
    }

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
   * Peeks at the whole character at or after the current position, without
   * consuming anything: the two code units of a surrogate pair together, and
   * any other code unit alone. This is for an error's message, which quotes
   * a character whole.
   *
   * @param {number} [offset] How far past the current position the
   *   character begins, in code units, as for {@link #peek}, and less than
   *   one less than {@link CharStream.MAX_LOOKAHEAD}. Default `0`.
   * @returns {string} The character, or `''` if past the end.
   */
  peekChar(offset = 0) {
    const c = this.peek(offset);

    if ((c >= '\ud800') && (c <= '\udbff')) {
      const low = this.peek(offset + 1);

      if ((low >= '\udc00') && (low <= '\udfff')) {
        return c + low;
      }
    }

    return c;
  }

  /**
   * Rewinds to the start of the current token, per {@link #startToken}.
   *
   * @throws {FlanArgError} Thrown if the last token was ended
   *   ({@link #endToken}) and no other has started.
   */
  resetToken() {
    const start = this.#tokenStart;

    if (start === Infinity) {
      throw FlanArgError.noCurrentToken();
    }

    this.#rewind(start);
  }

  /**
   * Gets the text from a position through the current position, as the stream
   * keeps it for locating errors: for a parser which, having found an error,
   * must look back at text it has already read to locate it. Reading with
   * located errors, a caller may give any position at or after the start of the
   * current value (see {@link #beginValue}); reading with minimal errors, no
   * text is kept, and the result is `null`, as it is for text longer than a
   * string can be (`StringUtil.MAX_LENGTH`). Asking costs time in proportion to
   * the text kept, so it is meant for errors only.
   *
   * @param {number} position The absolute position, at or after the start of
   *   the current value and at or before the current position.
   * @returns {?string} The text, or `null` when reading with minimal errors
   *   or when the text is too long.
   */
  retainedTextFrom(position) {
    if ((this.position - position) > this.#maxLength) {
      return null;
    }

    return this.#locator.textFrom(
      position, [...this.#held, this.#buffer.slice(0, this.#index)]);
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
   * @throws {FlanSyntaxError} Thrown if the current token's text, the
   *   run included, is longer than `StringUtil.MAX_LENGTH`.
   */
  scanRun(regex) {
    const run = this.#scanRunHere(regex);

    // We continue a run that the buffer ends in the chunks that follow.
    return ((this.#index < this.#buffer.length) || !this.#pull())
      ? run
      : this.#scanRunOn(regex, run);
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
   * literal must be no longer than {@link CharStream.MAX_LOOKAHEAD}. The stream
   * reads ahead only while what it has may be the start of the literal, so
   * that a value which is complete does not wait for more text.
   *
   * @param {string} literal The literal.
   * @returns {boolean} `true` iff the text at the current position starts
   *   with `literal`.
   */
  startsWith(literal) {
    CharStream.#checkLookahead(literal.length);

    while ((this.#buffer.length - this.#index) < literal.length) {
      if (!literal.startsWith(this.#buffer.slice(this.#index))
          || !this.#pull()) {
        return false;
      }
    }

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
   * @throws {FlanSyntaxError} Thrown if the text is longer than
   *   `StringUtil.MAX_LENGTH`.
   * @throws {FlanArgError} Thrown if the last token was ended
   *   ({@link #endToken}) and no other has started.
   */
  tokenText() {
    const start = this.#tokenStart;

    if (start === Infinity) {
      throw FlanArgError.noCurrentToken();
    }

    return this.#textFrom(start);
  }

  /**
   * Gets how much text is buffered, held text included. For unit tests,
   * which check that the buffer stays bounded.
   *
   * @returns {number} The buffered length, in UTF-16 code units.
   */
  _testing_bufferLength() {
    let replayed = 0;

    for (let i = 0; i < this.#replay.length; i++) {
      replayed += this.#replay[i].length;
    }

    return (this.#bufferStart - this.#heldStart) + this.#buffer.length
      + replayed;
  }

  /**
   * Gets the length of the buffer string itself, held and replayed text not
   * included. For unit tests, which check that a rewind joins nothing.
   *
   * @returns {number} The buffer's length, in UTF-16 code units.
   */
  _testing_bufferStringLength() {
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
   * Consumes the maximal run of characters at the current position that a run
   * regex matches, within the buffer, returning it: one step of
   * {@link #scanRun}. The token's text, the run included, is checked against
   * `StringUtil.MAX_LENGTH` at each step, so that the stream throws for a long
   * token within a chunk of passing the limit.
   *
   * @param {RegExp} regex The run regex.
   * @returns {string} The run, possibly empty.
   */
  #scanRunHere(regex) {
    const start = this.#index;

    regex.lastIndex = start;
    regex.test(this.#buffer);
    this.#index = regex.lastIndex;

    if (((this.#bufferStart + this.#index) - this.#tokenStart)
        > this.#maxLength) {
      throw this.#tokenTooLong(this.#tokenStart);
    }

    return this.#buffer.slice(start, this.#index);
  }

  /**
   * Continues a run that the buffer ended, for {@link #scanRun}, through
   * the chunks that follow.
   *
   * @param {RegExp} regex The run regex.
   * @param {string} first The run so far.
   * @returns {string} The whole run.
   */
  #scanRunOn(regex, first) {
    let result = first;

    for (;;) {
      // The token's length, and so the result's, has been checked by
      // `#scanRunHere()`.
      result += this.#scanRunHere(regex);

      if ((this.#index < this.#buffer.length) || !this.#pull()) {
        return result;
      }
    }
  }

  /**
   * Gets the next chunk from the source. Once the source has thrown, so does
   * every call: a generator which has thrown says, if asked again, that it is
   * done, and a reader which looked ahead, and dropped the error, would take
   * the text to end there.
   *
   * @returns {{ value?: string, done?: boolean }} What the source gives.
   */
  #nextChunk() {
    if (this.#sourceError !== null) {
      throw this.#sourceError;
    }

    try {
      return this.#source.next();
    } catch (e) {
      this.#sourceError = e;
      throw e;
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
    if (this.#replay.length !== 0) {
      // Text read before a rewind, to read again first.
      this.#trim();
      this.#buffer += this.#replay.pop();
      return true;
    }

    if (this.#exhausted) {
      return false;
    }

    const { value: chunk, done } = this.#nextChunk();

    this.#trim();

    if (done) {
      this.#exhausted = true;
      return false;
    } else if ((typeof chunk !== 'string') || (chunk === '')) {
      throw FlanArgError.mustBe('chunk', 'non-empty string');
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
      throw FlanArgError.markOutOfOrder();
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
    const joined = (this.#bufferStart - this.#heldStart) + this.#buffer.length;

    if ((position < this.#bufferStart) && (joined <= this.#maxLength)) {
      // Back into the held text, which goes back into the buffer.
      this.#buffer      = this.#held.join('') + this.#buffer;
      this.#bufferStart = this.#heldStart;
      this.#held        = [];
    } else if (position < this.#bufferStart) {
      // Back into held text too long to join into one string (a string may
      // be no longer than `StringUtil.MAX_LENGTH`). The piece holding the
      // position becomes the buffer, the pieces before it stay held, and the
      // pieces after it, then the buffer as it was, are read again before the
      // source is (see `#pull()`).
      const held = this.#held;
      let   at   = this.#heldStart;
      let   i    = 0;

      while ((at + held[i].length) <= position) {
        at += held[i].length;
        i++;
      }

      const replay = this.#replay;

      if (this.#buffer !== '') {
        replay.push(this.#buffer);
      }

      for (let j = held.length - 1; j > i; j--) {
        replay.push(held[j]);
      }

      this.#buffer      = held[i];
      this.#bufferStart = at;
      this.#held        = held.slice(0, i);

      if (i === 0) {
        this.#heldStart = at;
      }
    }

    this.#index = position - this.#bufferStart;
  }

  /**
   * Gets the held text from an absolute position on, through the start of
   * the buffer. The pieces are concatenated, not copied into one string, so
   * that this costs time and memory in proportion to their number, not their
   * length.
   *
   * @param {number} position The absolute position, at or after the start of
   *   the held text.
   * @returns {string} The text, empty if the position is at or after the
   *   start of the buffer.
   */
  #heldFrom(position) {
    const held   = this.#held;
    let   at     = this.#heldStart;
    let   result = '';
    let   i      = 0;

    // Skip the pieces wholly before the position.
    for (; (i < held.length) && ((at + held[i].length) <= position); i++) {
      at += held[i].length;
    }

    if (i < held.length) {
      result = held[i].slice(position - at);

      for (i++; i < held.length; i++) {
        result += held[i];
      }
    }

    return result;
  }

  /**
   * Gets the text from an absolute position up to the current position.
   * Called by {@link #tokenText}, and by instances of `Mark`.
   *
   * @param {number} position The absolute position, at or after the start of
   *   the held text.
   * @returns {string} The text.
   */
  #textFrom(position) {
    const start = position - this.#bufferStart;

    if ((this.#index - start) > this.#maxLength) {
      throw this.#tokenTooLong(position);
    }

    return (start >= 0)
      ? this.#buffer.slice(start, this.#index)
      : this.#textFromHeld(position);
  }

  /**
   * {@link #textFrom} for a position in the held text, whose length has been
   * checked against `StringUtil.MAX_LENGTH`.
   *
   * @param {number} position The absolute position, before the buffer.
   * @returns {string} The text.
   */
  #textFromHeld(position) {
    return this.#heldFrom(position) + this.#buffer.slice(0, this.#index);
  }

  /**
   * Makes the error for a token whose text is too long.
   *
   * @param {number} position Where the token starts.
   * @returns {FlanSyntaxError} The error.
   */
  #tokenTooLong(position) {
    return FlanSyntaxError.tokenTooLong(
      this.#maxLength, this.locationAt(position));
  }

  /**
   * Lets go of the text before the oldest live mark, the current token's
   * start, and the current position, handing it to the locator; and moves
   * the consumed text after that point out of the buffer, into the held
   * text, so that the buffer keeps only what is not yet consumed.
   */
  #trim() {
    const floor   = this.rewindFloor;
    const locator = this.#locator;
    const held    = this.#held;

    // Let go of the held pieces before the floor, the last of them perhaps
    // in part.
    if ((held.length !== 0) && (this.#heldStart < floor)) {
      let dropped = 0;

      for (; dropped < held.length; dropped++) {
        const piece = held[dropped];
        const cut   = floor - this.#heldStart;

        if (cut < piece.length) {
          if (cut > 0) {
            locator.discard(piece.slice(0, cut));
            held[dropped]   = piece.slice(cut);
            this.#heldStart = floor;
          }
          break;
        }

        locator.discard(piece);
        this.#heldStart += piece.length;
      }

      held.splice(0, dropped);
    }

    const index = this.#index;

    if (index === 0) {
      return;
    }

    const buffer = this.#buffer;
    const cut    = Math.max(floor - this.#bufferStart, 0);

    if (cut > 0) {
      locator.discard(buffer.slice(0, cut));
    }

    if (index > cut) {
      if (held.length === 0) {
        this.#heldStart = this.#bufferStart + cut;
      }

      held.push(buffer.slice(cut, index));
    }

    this.#buffer       = buffer.slice(index);
    this.#bufferStart += index;
    this.#index        = 0;

    if (held.length === 0) {
      this.#heldStart = this.#bufferStart;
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
   * the six-character `base64` marker; and the farthest look is Flan's, ten
   * characters, for a sign directly before the word `infinity` (the sign, the
   * word, and the character after it).
   */
  static MAX_LOOKAHEAD = 10;

  /**
   * Validates read options, filling in the defaults. The options are:
   *
   * * `errors`, which selects what a syntax error carries: `located` (the
   *   default) for the line and column where it was found, in its message and
   *   as properties, at the cost of keeping the current value's text; or
   *   `minimal` for the message alone (and, at a parser's document level, the
   *   index of the value being read), keeping nothing. Reading well-formed
   *   text is the same either way.
   * * `origin`, for a text which continues a longer one, such as the rest of
   *   an input of which a reader has already taken some: where the text
   *   starts, so that located errors give lines and columns of the whole, as
   *   `{ line, column, afterCR }`, the 1-based line and column of the text's
   *   first character and whether the character before it was a carriage
   *   return (so that a newline first in the text completes that line break).
   *   `null` (the default) is the start of a text: line 1, column 1. Minimal
   *   errors have no use for it.
   *
   * @param {{ errors?: string, origin?: ?object }} options The options.
   * @returns {{ errors: string, origin: ?{ line: number, column: number,
   *   afterCR: boolean } }} The options, defaults filled in, frozen.
   * @throws {FlanArgError} Thrown if an option is unknown or has a
   *   bad value.
   */
  static optionsFrom(options) {
    if ((typeof options !== 'object') || (options === null)) {
      throw FlanArgError.mustBe('options', 'object');
    }

    for (const key of Object.keys(options)) {
      if ((key !== 'errors') && (key !== 'origin')) {
        throw FlanArgError.unknownOption('options', [key]);
      }
    }

    const { errors = 'located', origin = null } = options;

    if (!CharStream.ERRORS_VALUES.includes(errors)) {
      throw FlanArgError.mustBeOptionValue(
        'errors', CharStream.ERRORS_VALUES, errors);
    }

    return Object.freeze({ errors, origin: CharStream.#originFrom(origin) });
  }

  /**
   * Validates the `origin` read option (see {@link #optionsFrom}).
   *
   * @param {*} origin The option's value.
   * @returns {?{ line: number, column: number, afterCR: boolean }} The
   *   origin, frozen, or `null` for none.
   * @throws {FlanArgError} Thrown if it is neither `null` nor an
   *   origin.
   */
  static #originFrom(origin) {
    if (origin === null) {
      return null;
    }

    const { line, column, afterCR = false } = origin;
    const isCount = (n) => Number.isSafeInteger(n) && (n >= 1);

    if (!(isCount(line) && isCount(column) && (typeof afterCR === 'boolean'))) {
      throw FlanArgError.mustBe(
        'origin', '{ line: number, column: number, afterCR?: boolean }');
    }

    return Object.freeze({ line, column, afterCR });
  }

  /**
   * Checks a lookahead distance against the limit.
   *
   * @param {number} count How many characters past the current position are
   *   being looked at.
   */
  static #checkLookahead(count) {
    if (!Number.isInteger(count) || (count < 1)) {
      throw FlanArgError.mustBeNonNegativeInteger('offset', count - 1);
    } else if (count > CharStream.MAX_LOOKAHEAD) {
      throw FlanArgError.mustBeAtMost('offset', CharStream.MAX_LOOKAHEAD - 1, count - 1);
    }
  }

  /**
   * A position in a stream, for rewinding to and for reading the text consumed
   * since. Made only by {@link CharStream#mark}, and used exactly once, by one
   * of its three methods, before any mark taken before it. Like the stream, an
   * instance is a stateful handle (it records whether it has been used), not a
   * piece of data, so it is not frozen; the tokenizers take one per token, so
   * this matters.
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
        throw FlanArgError.markNotLive();
      }

      this.#stream.#retire(this.#depth);
      this.#depth = 0;
    }

    static {
      Object.freeze(this);
    }
  };

  static {
    Object.freeze(this);
  }
}

/**
 * @typedef {InstanceType<typeof CharStream.Mark>} Mark A mark on a
 * `CharStream`, as {@link CharStream#mark} makes it.
 */
