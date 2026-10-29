import { FabrivalArgumentError } from '@this/error';

/**
 * A character stream over the text being parsed, shared by the tokenizers and
 * the parser. It is a plain character source with no knowledge of the
 * grammar: what is whitespace, a comment, or a token is the tokenizers'
 * business. The one thing it knows about the text is how to count lines and
 * columns for locations.
 *
 * The stream reads from a **chunk source**, an iterator of strings which
 * delivers the text incrementally (as a pipe, a socket, or a file read in
 * chunks would), and it keeps only a bounded buffer: characters are consumed in
 * order; lookahead is bounded, to {@link CharStream.MAX_LOOKAHEAD} characters
 * past the current position; rewinding is only to a live {@link
 * CharStream.Mark}, and the buffer keeps only the text from the oldest live
 * mark (or the current position, if earlier) onward, so memory is bounded by
 * the lookahead plus the longest span between a mark and its use, which for a
 * tokenizer is one token. Line and column are tracked as characters are
 * consumed. There is no access to the text as a whole and no seeking to an
 * arbitrary position.
 *
 * A mark is used exactly once: `mark.reset()` rewinds to it, or
 * `mark.textSince()` reads the text consumed since it; either releases it, as
 * does `mark.release()` for a mark that turns out not to be needed. A mark
 * that is never released pins the buffer from its position onward.
 */
export class CharStream {
  /** @type {Iterator<string>} The chunk source. */
  #source;

  /** @type {?string} The path (or other designation) of the source, if any. */
  #path;

  /** @type {string} The buffered text. */
  #buffer = '';

  /** @type {number} The absolute position of the first buffered character. */
  #bufferStart = 0;

  /** @type {boolean} Whether the source has delivered its last chunk. */
  #exhausted = false;

  /** @type {number} The current absolute position. */
  #position = 0;

  /** @type {number} The 1-based line number of the current position. */
  #line = 1;

  /** @type {number} The 1-based column number of the current position. */
  #column = 1;

  /**
   * @type {boolean} Whether the character before the current position is a
   * carriage return, so that a newline right after it is the second half of
   * a CRLF line break rather than a line break of its own.
   */
  #afterCR = false;

  /**
   * @type {boolean} Whether the last consumed character was a high surrogate
   * (so that the low surrogate which follows it does not count as a column).
   */
  #afterHighSurrogate = false;

  /** @type {Set<Mark>} The live marks. */
  #marks = new Set();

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
   */
  constructor(source, path = null) {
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

    this.#path = path;
  }

  /** @returns {boolean} Whether the stream is at the end of the text. */
  get atEnd() {
    this.#ensure(1);
    return this.#position >= this.#bufferEnd;
  }

  /**
   * @returns {{ path: ?string, line: number, column: number }} The location
   * of the current position, per the manual's errors page: lines are
   * separated by `\n` alone, and a column counts code points (a surrogate pair
   * is one column), with every other character, including `\r` and tab,
   * counting as one.
   */
  get location() {
    return { path: this.#path, line: this.#line, column: this.#column };
  }

  /** @returns {?string} The source path, or `null`. */
  get path() {
    return this.#path;
  }

  /**
   * Consumes characters, tracking line and column.
   *
   * @param {number} [count] How many characters (UTF-16 code units) to
   *   consume. Default `1`. Consuming past the end stops at the end.
   */
  advance(count = 1) {
    for (let i = 0; i < count; i++) {
      this.#ensure(1);

      if (this.#position >= this.#bufferEnd) {
        break;
      }

      const c      = this.#buffer[this.#position - this.#bufferStart];
      const isLow  = (c >= '\udc00') && (c <= '\udfff');
      const isHigh = (c >= '\ud800') && (c <= '\udbff');

      if (c === '\r') {
        this.#line++;
        this.#column = 1;
      } else if (c === '\n') {
        if (!this.#afterCR) {
          this.#line++;
          this.#column = 1;
        }
      } else if (isLow && this.#afterHighSurrogate) {
        // The low half of a surrogate pair: the pair is one code point, hence
        // one column, already counted at the high half.
      } else {
        this.#column++;
      }

      this.#afterHighSurrogate = isHigh;
      this.#afterCR            = (c === '\r');
      this.#position++;
    }

    if ((this.#position - this.#bufferStart) >= CharStream.#TRIM_THRESHOLD) {
      this.#trim();
    }
  }

  /**
   * Takes a mark at the current position. The mark is live until one of its
   * methods (`reset()`, `textSince()`, or `release()`) uses it.
   *
   * @returns {Mark} The mark.
   */
  mark() {
    const mark = new CharStream.Mark(
      this, this.#position, this.#line, this.#column,
      this.#afterHighSurrogate, this.#afterCR);

    this.#marks.add(mark);
    return mark;
  }

  /**
   * Peeks at a character at or after the current position, without consuming
   * anything.
   *
   * @param {number} [offset] How far past the current position, less than
   *   {@link CharStream.MAX_LOOKAHEAD}. Default `0`.
   * @returns {string} The character (one UTF-16 code unit), or `''` if past
   *   the end.
   */
  peek(offset = 0) {
    CharStream.#checkLookahead(offset + 1);
    this.#ensure(offset + 1);
    return this.#buffer[this.#position + offset - this.#bufferStart] ?? '';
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
    return this.#buffer.startsWith(literal, this.#position - this.#bufferStart);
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

  /** @returns {number} The absolute position just past the buffered text. */
  get #bufferEnd() {
    return this.#bufferStart + this.#buffer.length;
  }

  /**
   * Pulls chunks from the source until the buffer covers the given number of
   * characters from the current position, or the source is exhausted.
   *
   * @param {number} count How many characters are wanted.
   */
  #ensure(count) {
    while (!this.#exhausted && (this.#bufferEnd < this.#position + count)) {
      const { value: chunk, done } = this.#source.next();

      if (done) {
        this.#exhausted = true;
      } else if ((typeof chunk !== 'string') || (chunk === '')) {
        throw FabrivalArgumentError.mustBe('chunk', 'non-empty string');
      } else {
        this.#buffer += chunk;
      }
    }
  }

  /**
   * Retires a mark: checks that it is live and removes it from the live set.
   * Called only by instances of `Mark`.
   *
   * @param {Mark} mark The mark.
   * @throws {FabrivalArgumentError} Thrown if the mark is not live.
   */
  #retire(mark) {
    if (!this.#marks.has(mark)) {
      throw FabrivalArgumentError.markNotLive();
    }

    this.#marks.delete(mark);
  }

  /**
   * Rewinds to a position, restoring the location state that goes with it.
   * Called only by instances of `Mark`.
   *
   * @param {number} position The absolute position.
   * @param {number} line The line there.
   * @param {number} column The column there.
   * @param {boolean} afterHighSurrogate The surrogate state there.
   * @param {boolean} afterCR The carriage-return state there.
   */
  #rewind(position, line, column, afterHighSurrogate, afterCR) {
    this.#position           = position;
    this.#line               = line;
    this.#column             = column;
    this.#afterHighSurrogate = afterHighSurrogate;
    this.#afterCR            = afterCR;
    this.#trim();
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
    const start = this.#bufferStart;

    return this.#buffer.slice(position - start, this.#position - start);
  }

  /**
   * Discards buffered text before the oldest live mark and the current
   * position, whichever is earlier.
   */
  #trim() {
    let floor = this.#position;

    for (const mark of this.#marks) {
      floor = Math.min(floor, mark.position);
    }

    if (floor > this.#bufferStart) {
      this.#buffer      = this.#buffer.slice(floor - this.#bufferStart);
      this.#bufferStart = floor;
    }
  }

  //
  // Static members
  //

  /**
   * @type {number} How far past the current position {@link #peek} may look,
   * and the longest literal {@link #startsWith} accepts. Two characters are
   * all the tokenizers and the parser need (for the two-character delimiters
   * and for comment starts); the limit leaves some slack.
   */
  static MAX_LOOKAHEAD = 8;

  /**
   * @type {number} How far the current position may run ahead of the buffer's
   * start, with no live mark holding the text, before {@link #advance} trims
   * the buffer. (Releasing a mark always trims.)
   */
  static #TRIM_THRESHOLD = 64;

  /**
   * A position in a stream, for rewinding to and for reading the text
   * consumed since. Made only by {@link CharStream#mark}, and used exactly
   * once, by one of its three methods.
   */
  static Mark = class Mark {
    /** @type {CharStream} The stream. */
    #stream;

    /** @type {number} The absolute position. */
    #position;

    /** @type {number} The line at the position. */
    #line;

    /** @type {number} The column at the position. */
    #column;

    /** @type {boolean} The stream's surrogate state at the position. */
    #afterHighSurrogate;

    /** @type {boolean} The stream's carriage-return state at the position. */
    #afterCR;

    /**
     * Constructs an instance.
     *
     * @param {CharStream} stream The stream.
     * @param {number} position The absolute position.
     * @param {number} line The line.
     * @param {number} column The column.
     * @param {boolean} afterHighSurrogate The stream's surrogate state.
     * @param {boolean} afterCR The stream's carriage-return state.
     */
    constructor(stream, position, line, column, afterHighSurrogate, afterCR) {
      this.#stream             = stream;
      this.#position           = position;
      this.#line               = line;
      this.#column             = column;
      this.#afterHighSurrogate = afterHighSurrogate;
      this.#afterCR            = afterCR;
      Object.freeze(this);
    }

    /**
     * @returns {{ path: ?string, line: number, column: number }} The location
     * of the position.
     */
    get location() {
      return {
        path:   this.#stream.path,
        line:   this.#line,
        column: this.#column
      };
    }

    /** @returns {number} The absolute position. */
    get position() {
      return this.#position;
    }

    /**
     * Releases this mark without using it. The mark must be live.
     */
    release() {
      this.#stream.#retire(this);
      this.#stream.#trim();
    }

    /**
     * Rewinds the stream to this mark, releasing it. The mark must be live.
     */
    reset() {
      this.#stream.#retire(this);
      this.#stream.#rewind(
        this.#position, this.#line, this.#column, this.#afterHighSurrogate,
        this.#afterCR);
    }

    /**
     * Gets the text the stream has consumed since this mark, releasing it. The
     * mark must be live.
     *
     * @returns {string} The text.
     */
    textSince() {
      const stream = this.#stream;
      const result = stream.#textFrom(this.#position);

      stream.#retire(this);
      stream.#trim();

      return result;
    }

    static {
      Object.freeze(this);
    }
  };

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
