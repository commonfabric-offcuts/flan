import { FabrivalArgumentError, FabrivalSyntaxError } from '@this/error';
import { BaseTokenizer } from '@this/lexer';

/**
 * Tokenizer for string literals. {@link #next} tokenizes the contents, with
 * the stream positioned just past the opening `"`: `chars` runs, `escape`
 * sequences, and line `continuation`s, up to the `closeQuote`. Whitespace
 * inside a string is content, so nothing is skipped before a token.
 *
 * {@link #readString} is the parser for a whole literal, both quotes included:
 * with the stream at the opening `"`, it consumes it, reads the contents
 * through the closing `"`, and returns the decoded string. It reads the same
 * runs and escapes as the tokens, with the same scanning code, without
 * making a token of each; a problem inside a string is reported where it is
 * (an invalid escape at its backslash) rather than at the string as a whole.
 */
export class StringTokenizer extends BaseTokenizer {
  // @defaultConstructor

  /**
   * Reads a whole string literal, with the stream positioned at its opening
   * `"`, through its closing `"`, and returns the decoded string.
   *
   * @returns {string} The string's value.
   * @throws {FabrivalArgumentError} Thrown if the stream is not at a `"`.
   * @throws {FabrivalSyntaxError} Thrown if the text ends before the closing
   *   `"`, or an escape is invalid.
   */
  readString() {
    const stream = this._prot_stream;
    let   result = '';

    if (stream.peek() !== '"') {
      throw FabrivalArgumentError.streamNotAt('an opening `"`');
    }

    stream.advance();

    for (;;) {
      result += this.#scanChars();

      const c = stream.peek();

      if (c === '"') {
        stream.advance();
        return result;
      } else if (c === '\\') {
        result += this.#scanEscape();
      } else {
        // `#scanChars()` stops only at a quote, a backslash, or the end.
        throw FabrivalSyntaxError.unterminatedString(stream.location);
      }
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
      const next = stream.peek(1);
      const kind = ((next === '\n') || (next === '\r'))
        ? 'continuation'
        : 'escape';

      return this._prot_token(kind, this.#scanEscape());
    }

    return this._prot_token('chars', this.#scanChars());
  }

  /**
   * Scans a run of characters that stand for themselves (possibly empty),
   * stopping at a quote, a backslash, or the end of the text. A raw line
   * break in the run (`\n`, `\r`, or `\r\n`) is one newline.
   *
   * @returns {string} The run.
   * @throws {FabrivalSyntaxError} Thrown at a control character which may
   *   not appear raw in a string.
   */
  #scanChars() {
    const stream = this._prot_stream;
    let   result = '';

    for (;;) {
      result += this._prot_scanRun(StringTokenizer.#CHARS_RUN_REGEX);

      const next = stream.peek();

      if (next === '\r') {
        // A raw line break is one newline, whether written as `\n`, `\r`, or
        // `\r\n`; the run regex passes `\n` through as itself, so only the
        // `\r` forms need normalizing here.
        stream.advance();
        if (stream.peek() === '\n') {
          stream.advance();
        }
        result += '\n';
      } else if ((next !== '"') && (next !== '\\') && (next !== '')) {
        // The run stopped at a control character.
        throw FabrivalSyntaxError.stringControlCharacter(
          next.charCodeAt(0), stream.location);
      } else {
        return result;
      }
    }
  }

  /**
   * Scans an escape sequence or a line continuation, with the stream at the
   * backslash. Every problem with an escape is located at the backslash.
   *
   * @returns {string} The text it stands for (empty for a continuation).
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

      case '\n': {
        stream.advance(2);
        return '';
      }

      case '\r': {
        stream.advance((stream.peek(2) === '\n') ? 3 : 2);
        return '';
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

      case '': {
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
   * @type {RegExp} Run regex for characters that stand for themselves: all
   * but a quote, a backslash, and the ASCII control characters that may not
   * appear raw in a string (`U+0000` through `U+001F` and `U+007F`, other
   * than newline, carriage return, and tab). Written as the characters it
   * takes: tab, newline, carriage return, space through `~` less `"` and
   * `\\`, and every code unit from `U+0080` on.
   */
  static #CHARS_RUN_REGEX = /[\t\n -!#-[\]-~\u0080-\uffff]*/y;

  /** @type {RegExp} Run regex for hex digits. */
  static #HEX_RUN_REGEX = /[0-9a-fA-F]*/y;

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
