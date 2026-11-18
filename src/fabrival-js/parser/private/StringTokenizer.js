import { FabrivalArgumentError, FabrivalSyntaxError } from '@this/error';
import { BaseTokenizer, TextBuilder } from '@this/lexer';

/**
 * Tokenizer for string literals. {@link #next} tokenizes the contents of a
 * single-line string, with the stream positioned just past the opening `"`:
 * `chars` runs and `escape` sequences, up to the `closeQuote`. Whitespace
 * inside a string is content, so nothing is skipped before a token.
 *
 * {@link #readString} is the parser for a whole literal of either form, its
 * quotes included: with the stream at the opening `"`, it reads through the
 * closing `"` of a single-line string, or through the closing run of quotes
 * of a multi-line string (one that opens with three or more quotes), and
 * returns the decoded string. For a single-line string it reads the same
 * runs and escapes as the tokens, with the same scanning code, without
 * making a token of each; a problem inside a string is reported where it is
 * (an invalid escape at its backslash) rather than at the string as a whole.
 */
export class StringTokenizer extends BaseTokenizer {
  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * Reads a whole string literal, with the stream positioned at its opening
   * `"`, through its closing `"` or, for a multi-line string, its closing
   * run of quotes, and returns the decoded string.
   *
   * @returns {string} The string's value.
   * @throws {FabrivalArgumentError} Thrown if the stream is not at a `"`.
   * @throws {FabrivalSyntaxError} Thrown if the text ends before the string
   *   closes, an escape is invalid, or a multi-line string is not laid out
   *   as one must be.
   */
  readString() {
    const stream = this._prot_stream;

    if (stream.peek() !== '"') {
      throw FabrivalArgumentError.streamNotAt('an opening `"`');
    }

    stream.advance();

    // Two quotes are the empty string, and a third makes the run the opening
    // of a multi-line string.
    if ((stream.peek() === '"') && (stream.peek(1) === '"')) {
      return this.#readMultiLine();
    }

    // Most strings are a few pieces (runs, escapes, and line breaks), and we
    // build them by appending to a string; we build a string of many pieces the
    // rest of the way with a `TextBuilder`, which keeps its memory in
    // proportion to its length.
    let result = '';

    for (let pieces = 0; pieces < TextBuilder.MIN_PIECES; pieces += 2) {
      result += this._prot_scanRun(StringTokenizer.#CHARS_RUN_REGEX);

      const piece = this.#scanStop();

      if (piece === null) {
        return result;
      }

      result += piece;
    }

    const builder = new TextBuilder();

    builder.add(result);

    for (;;) {
      builder.add(this._prot_scanRun(StringTokenizer.#CHARS_RUN_REGEX));

      const piece = this.#scanStop();

      if (piece === null) {
        return builder.text;
      }

      builder.add(piece);
    }
  }

  /** @override */
  _impl_next() {
    const stream = this._prot_stream;
    const c      = stream.peek();

    if (c === '"') {
      stream.advance();
      return this._prot_token('closeQuote', null);
    } else if (c === '\\') {
      return this._prot_token('escape', this.#scanEscape());
    }

    // A run of characters that stand for themselves, up to a quote, a
    // backslash, or the end.
    const chars = this._prot_scanRun(StringTokenizer.#CHARS_RUN_REGEX);
    const next  = stream.peek();

    if ((next !== '"') && (next !== '\\') && (next !== '')) {
      // A line break or a control character, which this throws for.
      this.#scanStop();
    }

    return this._prot_token('chars', chars);
  }

  /**
   * Reads a multi-line string, with the stream just past the first quote of
   * its opening run, through its closing run. The indentation to take off of
   * each content line is the closing run's, so we first scan ahead to the
   * closing run for it, and then go back and read the content lines, so
   * that what is held of a long string is its text and its value, and
   * nothing per line.
   *
   * @returns {string} The string's value.
   * @throws {FabrivalSyntaxError} Thrown if the opening run is not the last
   *   thing on its line, a line begins with more quotes than the opening run
   *   has, a line with text does not begin with the closing run's
   *   indentation, the text ends before the closing run, or an escape is
   *   invalid.
   */
  #readMultiLine() {
    const stream = this._prot_stream;
    const count  =
      1 + this._prot_scanRun(StringTokenizer.#QUOTES_RUN_REGEX).length;

    if (!this.#scanLineBreak()) {
      throw (stream.peek() === '')
        ? FabrivalSyntaxError.unterminatedString(stream.location)
        : FabrivalSyntaxError.expected(
          'a line break after the opening quotes of a multi-line string',
          stream.location);
    }

    const mark        = stream.mark();
    const indentation = this.#scanToClosingRun(count);
    const builder     = new TextBuilder();

    mark.reset();

    for (;;) {
      const position = stream.position;
      const leading  =
        this._prot_scanRun(StringTokenizer.#INDENTATION_RUN_REGEX);
      let   quotes   = '';

      if (stream.peek() === '"') {
        const quotesAt = stream.position;

        quotes = this._prot_scanRun(StringTokenizer.#QUOTES_RUN_REGEX);

        if (quotes.length === count) {
          return builder.text;
        } else if (quotes.length > count) {
          throw FabrivalSyntaxError.multiLineStringQuotes(
            quotes.length, count, stream.locationAt(quotesAt));
        }
      }

      // With no closing run ahead, a problem ends the read at this line or a
      // later one, and no line is checked against an indentation.
      if (indentation !== null) {
        if (leading.startsWith(indentation)) {
          if (leading.length !== indentation.length) {
            builder.add(leading.slice(indentation.length));
          }
        } else {
          // A line of nothing but whitespace need not begin with the
          // indentation, and one that does not is an empty line.
          const next = (quotes === '') ? stream.peek() : '"';

          if ((next !== '\n') && (next !== '\r')) {
            throw FabrivalSyntaxError.multiLineStringIndentation(
              stream.locationAt(position));
          }
        }
      }

      if (quotes !== '') {
        builder.add(quotes);
      }

      builder.add(this.#scanLineRest());
    }
  }

  /**
   * Scans ahead from the start of the first content line of a multi-line
   * string to its closing run, for the closing run's indentation. This looks
   * only at how each line begins: the problems within lines are left for
   * the read of the content lines to report, in order.
   *
   * @param {number} count How many quotes the opening run has.
   * @returns {?string} The indentation of the closing run, or `null` if
   *   there is none ahead: a line begins with a longer run of quotes first,
   *   or the text ends.
   */
  #scanToClosingRun(count) {
    const stream = this._prot_stream;

    for (;;) {
      const indentation =
        this._prot_scanRun(StringTokenizer.#INDENTATION_RUN_REGEX);

      if (stream.peek() === '"') {
        const quotes = this._prot_scanRun(StringTokenizer.#QUOTES_RUN_REGEX);

        if (quotes.length >= count) {
          return (quotes.length === count) ? indentation : null;
        }
      }

      stream.skipRun(StringTokenizer.#LINE_RUN_REGEX);

      if (!this.#scanLineBreak()) {
        return null;
      }
    }
  }

  /**
   * Scans the rest of a content line of a multi-line string, through its line
   * break: runs of characters that stand for themselves (a quote among
   * them) and escapes, up to the line break, which a backslash just before it
   * suppresses.
   *
   * @returns {string} The text it stands for, ending with a newline unless a
   *   backslash ends the line.
   * @throws {FabrivalSyntaxError} Thrown at the end of the text, at a control
   *   character which may not appear raw in a string, or for an invalid
   *   escape.
   */
  #scanLineRest() {
    const stream = this._prot_stream;
    let   result = '';

    for (;;) {
      result += this._prot_scanRun(StringTokenizer.#LINE_CHARS_RUN_REGEX);

      const c = stream.peek();

      if (c === '\\') {
        const next = stream.peek(1);

        if ((next === '\n') || (next === '\r')) {
          // The backslash that suppresses the line's newline.
          stream.advance();
          this.#scanLineBreak();
          return result;
        }

        result += this.#scanEscape();
      } else if (this.#scanLineBreak()) {
        return `${result}\n`;
      } else if (c === '') {
        throw FabrivalSyntaxError.unterminatedString(stream.location);
      } else {
        throw FabrivalSyntaxError.stringControlCharacter(
          c.charCodeAt(0), stream.location);
      }
    }
  }

  /**
   * Consumes a line break (`\n`, `\r`, or `\r\n` as one), if the stream is
   * at one.
   *
   * @returns {boolean} Whether it was.
   */
  #scanLineBreak() {
    const stream = this._prot_stream;
    const c      = stream.peek();

    if (c === '\n') {
      stream.advance();
    } else if (c === '\r') {
      stream.advance((stream.peek(1) === '\n') ? 2 : 1);
    } else {
      return false;
    }

    return true;
  }

  /**
   * Scans what stops a run of characters that stand for themselves in a
   * single-line string: the closing quote, or an escape.
   *
   * @returns {?string} The text an escape stands for, or `null` for the
   *   closing quote, which is consumed.
   * @throws {FabrivalSyntaxError} Thrown at the end of the text or of the
   *   line, or at a control character which may not appear raw in a string.
   */
  #scanStop() {
    const stream = this._prot_stream;
    const c      = stream.peek();

    switch (c) {
      case '"': {
        stream.advance();
        return null;
      }

      case '\\': {
        return this.#scanEscape();
      }

      case '':
      case '\n':
      case '\r': {
        // A single-line string ends on the line it begins on.
        throw FabrivalSyntaxError.unterminatedString(stream.location);
      }

      default: {
        // The run stopped at a control character.
        throw FabrivalSyntaxError.stringControlCharacter(
          c.charCodeAt(0), stream.location);
      }
    }
  }

  /**
   * Scans an escape sequence, with the stream at the backslash. Every problem
   * with an escape is located at the backslash.
   *
   * @returns {string} The text it stands for.
   * @throws {FabrivalSyntaxError} Thrown if the escape is invalid, or the
   *   text or the line ends just after the backslash.
   */
  #scanEscape() {
    const stream   = this._prot_stream;
    const position = stream.position;
    const c        = stream.peek(1);

    switch (c) {
      case '\\':
      case '"':
      case 'n':
      case 't':
      case 'r':
      case 'e': {
        stream.advance(2);
        return /** @type {string} */ (StringTokenizer.#SIMPLE_ESCAPES.get(c));
      }

      case 'u': {
        stream.advance(2);
        if (stream.peek() !== '{') {
          throw FabrivalSyntaxError.expected(
            '`{` after `\\u`', stream.locationAt(position));
        }
        stream.advance();
        const hex = this._prot_scanRun(StringTokenizer.#HEX_RUN_REGEX);
        if ((hex === '') || (stream.peek() !== '}')) {
          throw FabrivalSyntaxError.invalidUnicodeEscape(
            stream.locationAt(position));
        }
        stream.advance();
        const codePoint = parseInt(hex, 16);
        if (codePoint > 0x10ffff) {
          throw FabrivalSyntaxError.codePointOutOfRange(
            hex, stream.locationAt(position));
        }
        return String.fromCodePoint(codePoint);
      }

      case '':
      case '\n':
      case '\r': {
        throw FabrivalSyntaxError.unterminatedString(
          stream.locationAt(position));
      }

      default: {
        throw FabrivalSyntaxError.invalidEscape(c, stream.locationAt(position));
      }
    }
  }

  //
  // Static members
  //

  /**
   * @type {RegExp} Run regex for characters that stand for themselves in a
   * single-line string: all but a quote, a backslash, and the ASCII control
   * characters (`U+0000` through `U+001F` and `U+007F`) other than tab.
   * Written as the characters it takes: tab, space through `~` less `"` and
   * `\\`, and every code unit from `U+0080` on.
   */
  static #CHARS_RUN_REGEX = /[\t -!#-[\]-~\u0080-\uffff]*/y;

  /** @type {RegExp} Run regex for hex digits. */
  static #HEX_RUN_REGEX = /[0-9a-fA-F]*/y;

  /**
   * @type {RegExp} Run regex for the whitespace that begins a line of a
   * multi-line string, of which its indentation is made: spaces and tabs.
   */
  static #INDENTATION_RUN_REGEX = /[\t ]*/y;

  /**
   * @type {RegExp} Run regex for the characters that stand for themselves
   * within a line of a multi-line string: those of {@link #CHARS_RUN_REGEX},
   * and a quote.
   */
  static #LINE_CHARS_RUN_REGEX = /[\t -[\]-~\u0080-\uffff]*/y;

  /**
   * @type {RegExp} Run regex for the characters of a line: all but those of
   * a line break.
   */
  static #LINE_RUN_REGEX = /[^\n\r]*/y;

  /** @type {RegExp} Run regex for quotes. */
  static #QUOTES_RUN_REGEX = /"*/y;

  /**
   * @type {Map<string, string>} The one-character escapes, from the character
   * after the backslash to the text it stands for.
   */
  static #SIMPLE_ESCAPES = new Map([
    ['\\', '\\'], ['"', '"'], ['n', '\n'], ['t', '\t'], ['r', '\r'],
    ['e', '\x1b']
  ]);

  static {
    Object.freeze(this);
  }
}
