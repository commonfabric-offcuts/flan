import { FlanArgError, FlanSyntaxError } from '@this/error';
import { BaseTokenizer, TextBuilder } from '@this/lexer';
import { FlanText } from '@this/text-syntax';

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
   * @throws {FlanArgError} Thrown if the stream is not at a `"`.
   * @throws {FlanSyntaxError} Thrown if the text ends before the string
   *   closes, an escape is invalid, or a multi-line string is not laid out
   *   as one must be.
   */
  readString() {
    const stream = this._prot_stream;

    if (stream.peek() !== '"') {
      throw FlanArgError.streamNotAt('an opening `"`');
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
      result = FlanText.join(result,
        this._prot_scanRun(StringTokenizer.#CHARS_RUN_REGEX));

      const piece = this.#scanStop();

      if (piece === null) {
        return result;
      }

      result = FlanText.join(result, piece);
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
   * its opening run, through its closing run. The closing run is the first
   * run of as many quotes as the opening run which begins a line, after the
   * line's indentation and, optionally, a `-`, which says that the string
   * does not end with a newline. The indentation to take off of each content
   * line is the closing line's, so we first scan ahead to the closing line
   * for it, and then go back and read the content lines, so that what is
   * held of a long string is its text and its value, and nothing per line.
   * Based on Swift's multiline string literals, with the differences noted
   * in this package's `README.md`.
   *
   * @returns {string} The string's value.
   * @throws {FlanSyntaxError} Thrown if the opening run is not the last
   *   thing on its line, a line begins with more quotes than the opening run
   *   has (after a `-` or not), a line with text does not begin with the
   *   closing line's indentation, a `-` closes a string which has no newline
   *   for it to take off, the text ends before the closing run, or an escape
   *   is invalid.
   */
  #readMultiLine() {
    const stream = this._prot_stream;
    const count  =
      1 + this._prot_scanRun(StringTokenizer.#QUOTES_RUN_REGEX).length;

    if (!this.#scanLineBreak()) {
      throw (stream.peek() === '')
        ? FlanSyntaxError.unterminatedString(stream.location)
        : FlanSyntaxError.expected(
          'a line break after the opening quotes of a multi-line string',
          stream.location);
    }

    const mark        = stream.mark();
    const indentation = this.#scanToClosingRun(count);
    const builder     = new TextBuilder();

    // Whether there is a content line before the line in hand, and whether
    // the newline of that line is still owed: a content line's newline is
    // added when the next line turns out to be a content line or a closing
    // run with no `-`, and a `-` takes it off by leaving it out.
    let hasLines    = false;
    let owesNewline = false;

    mark.reset();

    for (;;) {
      const position = stream.position;
      const leading  =
        this._prot_scanRun(StringTokenizer.#INDENTATION_RUN_REGEX);
      const leadAt   = stream.position;
      const hasDash  = (stream.peek() === '-') && (stream.peek(1) === '"');
      let   lead     = '';

      if (hasDash || (stream.peek() === '"')) {
        if (hasDash) {
          stream.advance();
        }

        const quotes = this._prot_scanRun(StringTokenizer.#QUOTES_RUN_REGEX);

        if (quotes.length === count) {
          if (!hasDash) {
            if (owesNewline) {
              builder.add('\n');
            }
          } else if (!hasLines) {
            throw FlanSyntaxError.multiLineStringDashNoLines(
              stream.locationAt(leadAt));
          } else if (!owesNewline) {
            throw FlanSyntaxError.multiLineStringDashNoNewline(
              stream.locationAt(leadAt));
          }

          return builder.text;
        } else if (quotes.length > count) {
          throw FlanSyntaxError.multiLineStringQuotes(
            quotes.length, count, hasDash, stream.locationAt(leadAt));
        }

        lead = hasDash ? `-${quotes}` : quotes;
      }

      // With no closing run ahead, a problem ends the read at this line or a
      // later one, and no line is checked against an indentation.
      if (indentation !== null) {
        if (leading.startsWith(indentation)) {
          if (leading.length !== indentation.length) {
            lead = `${leading.slice(indentation.length)}${lead}`;
          }
        } else {
          // A line of nothing but whitespace need not begin with the
          // indentation, and one that does not is an empty line.
          const next = (lead === '') ? stream.peek() : '"';

          if ((next !== '\n') && (next !== '\r')) {
            throw FlanSyntaxError.multiLineStringIndentation(
              stream.locationAt(position));
          }
        }
      }

      if (owesNewline) {
        lead = `\n${lead}`;
      }

      if (lead !== '') {
        builder.add(lead);
      }

      hasLines    = true;
      owesNewline = this.#scanLineRest(builder);
    }
  }

  /**
   * Scans ahead from the start of the first content line of a multi-line
   * string to its closing run, for the closing line's indentation: the
   * spaces and tabs before the closing run, or before the `-` in front of
   * it. This looks only at how each line begins: the problems within lines
   * are left for the read of the content lines to report, in order.
   *
   * @param {number} count How many quotes the opening run has.
   * @returns {?string} The indentation of the closing line, or `null` if
   *   there is none ahead: a line begins with a longer run of quotes first
   *   (after a `-` or not), or the text ends.
   */
  #scanToClosingRun(count) {
    const stream = this._prot_stream;

    for (;;) {
      const indentation =
        this._prot_scanRun(StringTokenizer.#INDENTATION_RUN_REGEX);

      const hasDash = (stream.peek() === '-') && (stream.peek(1) === '"');

      if (hasDash || (stream.peek() === '"')) {
        if (hasDash) {
          stream.advance();
        }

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
   * suppresses. The text they stand for goes into the given builder, with no
   * newline for the line break.
   *
   * @param {TextBuilder} builder Where the text goes.
   * @returns {boolean} Whether the line's newline is owed: `true` unless a
   *   backslash ends the line.
   * @throws {FlanSyntaxError} Thrown at the end of the text, at a control
   *   character which may not appear raw in a string, or for an invalid
   *   escape.
   */
  #scanLineRest(builder) {
    const stream = this._prot_stream;
    let   result = '';

    for (;;) {
      result = FlanText.join(result,
        this._prot_scanRun(StringTokenizer.#LINE_CHARS_RUN_REGEX));

      const c = stream.peek();

      if (c === '\\') {
        const next = stream.peek(1);

        if ((next === '\n') || (next === '\r')) {
          // The backslash that suppresses the line's newline.
          stream.advance();
          this.#scanLineBreak();
          builder.add(result);
          return false;
        }

        result = FlanText.join(result, this.#scanEscape());
      } else if (this.#scanLineBreak()) {
        builder.add(result);
        return true;
      } else if (c === '') {
        throw FlanSyntaxError.unterminatedString(stream.location);
      } else {
        throw FlanSyntaxError.stringControlCharacter(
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
   * @throws {FlanSyntaxError} Thrown at the end of the text or of the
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
        throw FlanSyntaxError.unterminatedString(stream.location);
      }

      default: {
        // The run stopped at a control character.
        throw FlanSyntaxError.stringControlCharacter(
          c.charCodeAt(0), stream.location);
      }
    }
  }

  /**
   * Scans an escape sequence, with the stream at the backslash. Every problem
   * with an escape is located at the backslash.
   *
   * @returns {string} The text it stands for.
   * @throws {FlanSyntaxError} Thrown if the escape is invalid, or the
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
          throw FlanSyntaxError.expected(
            '`{` after `\\u`', stream.locationAt(position));
        }
        stream.advance();
        const hex = this._prot_scanRun(StringTokenizer.#HEX_RUN_REGEX);
        if (hex === '') {
          throw FlanSyntaxError.invalidUnicodeEscape(
            stream.locationAt(position));
        } else if (stream.peek() !== '}') {
          // More than one code point, or an invalid escape.
          return this.#scanUnicodeEscapeRest(hex, position);
        }
        stream.advance();
        return this.#codePointText(hex, position);
      }

      case '':
      case '\n':
      case '\r': {
        throw FlanSyntaxError.unterminatedString(
          stream.locationAt(position));
      }

      default: {
        throw FlanSyntaxError.invalidEscape(
          stream.peekChar(1), stream.locationAt(position));
      }
    }
  }

  /**
   * Scans the rest of a `\u{...}` escape of more than one code point, with
   * the stream just past the hex digits of its first: each further one is a
   * comma, with any number of spaces on either side of it, and hex digits,
   * and the `}` follows the last digits directly. The syntax of the whole
   * escape is checked before the range of any of its code points.
   *
   * @param {string} first The hex digits of the first code point.
   * @param {number} position The position of the escape's backslash, where
   *   every problem with it is located.
   * @returns {string} The text it stands for.
   * @throws {FlanSyntaxError} Thrown if the escape is invalid, or a code
   *   point in it is out of range.
   */
  #scanUnicodeEscapeRest(first, position) {
    const stream = this._prot_stream;
    const hexes  = [first];

    for (;;) {
      this._prot_scanRun(StringTokenizer.#SPACES_RUN_REGEX);

      if (stream.peek() !== ',') {
        throw FlanSyntaxError.invalidUnicodeEscape(
          stream.locationAt(position));
      }

      stream.advance();
      this._prot_scanRun(StringTokenizer.#SPACES_RUN_REGEX);

      const hex = this._prot_scanRun(StringTokenizer.#HEX_RUN_REGEX);

      if (hex === '') {
        throw FlanSyntaxError.invalidUnicodeEscape(
          stream.locationAt(position));
      }

      hexes.push(hex);

      if (stream.peek() === '}') {
        stream.advance();
        break;
      }
    }

    let result = '';

    for (const hex of hexes) {
      result = FlanText.join(result, this.#codePointText(hex, position));
    }

    return result;
  }

  /**
   * Gets the text of one code point of a `\u{...}` escape.
   *
   * @param {string} hex The code point's hex digits, at least one.
   * @param {number} position The position of the escape's backslash.
   * @returns {string} The text: the code point, which may be an unpaired
   *   surrogate.
   * @throws {FlanSyntaxError} Thrown if the code point is out of range.
   */
  #codePointText(hex, position) {
    const codePoint = parseInt(hex, 16);

    if (codePoint > 0x10ffff) {
      throw FlanSyntaxError.codePointOutOfRange(
        hex, this._prot_stream.locationAt(position));
    }

    return String.fromCodePoint(codePoint);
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

  /**
   * @type {RegExp} Run regex for the spaces around a comma in a `\u{...}`
   * escape: spaces (`U+0020`) only.
   */
  static #SPACES_RUN_REGEX = / */y;

  static {
    Object.freeze(this);
  }
}
