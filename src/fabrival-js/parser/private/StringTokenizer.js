import { FabrivalArgumentError, FabrivalSyntaxError } from '@this/error';
import { BaseTokenizer, Token } from '@this/lexer';

/** @typedef {import('@this/lexer').Mark} Mark */

/**
 * Tokenizer for string literals. {@link #next} tokenizes the contents, with
 * the stream positioned just past the opening `"`: `chars` runs, `escape`
 * sequences, and line `continuation`s, up to the `closeQuote`, so that a
 * problem inside a string is reported at the token where it is (an invalid
 * escape at its backslash) rather than at the string as a whole. Whitespace
 * inside a string is content, so nothing is skipped before a token.
 *
 * {@link #readString} is the parser for a whole literal, both quotes included:
 * with the stream at the opening `"`, it consumes it, reads the content tokens
 * through the `closeQuote`, and returns the decoded string.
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
    const parts  = [];

    if (stream.peek() !== '"') {
      throw FabrivalArgumentError.streamNotAt('an opening `"`');
    }

    stream.advance();

    for (;;) {
      const token = this.next();

      switch (token.kind) {
        case 'closeQuote': {
          return parts.join('');
        }

        case 'end': {
          throw FabrivalSyntaxError.unterminatedString(token.location);
        }

        default: {
          parts.push(token.value);
        }
      }
    }
  }

  /** @override */
  _impl_next(mark) {
    const stream = this._prot_stream;
    const c      = stream.peek();

    if (c === '"') {
      stream.advance();
      return this._prot_token('closeQuote', mark, null);
    } else if (c === '\\') {
      return this.#scanEscape(mark);
    }

    for (;;) {
      const next = stream.peek();

      if (stream.atEnd || (next === '"') || (next === '\\')) {
        break;
      }

      const control = StringTokenizer.#disallowedControlOf(next);

      if (control !== null) {
        throw FabrivalSyntaxError.stringControlCharacter(
          control, stream.location);
      }

      stream.advance();
    }

    const text = mark.textSince();

    return new Token('chars', text, text, mark.location);
  }

  /**
   * Scans an escape sequence or a line continuation, with the stream at the
   * backslash. Every problem with an escape is located at the backslash.
   *
   * @param {Mark} mark Mark at the backslash.
   * @returns {Token} The `escape` or `continuation` token.
   */
  #scanEscape(mark) {
    const stream   = this._prot_stream;
    const location = mark.location;
    const c        = stream.peek(1);

    switch (c) {
      case '\\':
      case '"':
      case 'n':
      case 't':
      case 'r':
      case 'e': {
        stream.advance(2);
        return this._prot_token('escape', mark, StringTokenizer.#SIMPLE_ESCAPES.get(c));
      }

      case '\n': {
        stream.advance(2);
        return this._prot_token('continuation', mark, '');
      }

      case '\r': {
        stream.advance((stream.peek(2) === '\n') ? 3 : 2);
        return this._prot_token('continuation', mark, '');
      }

      case 'u': {
        stream.advance(2);
        if (stream.peek() !== '{') {
          throw FabrivalSyntaxError.expected('`{` after `\\u`', location);
        }
        stream.advance();
        const hex = this._prot_scanRun(/[0-9a-fA-F]/);
        if ((hex === '') || (stream.peek() !== '}')) {
          throw FabrivalSyntaxError.invalidUnicodeEscape(location);
        }
        stream.advance();
        const codePoint = parseInt(hex, 16);
        if (codePoint > 0x10ffff) {
          throw FabrivalSyntaxError.codePointOutOfRange(hex, location);
        }
        return this._prot_token('escape', mark, String.fromCodePoint(codePoint));
      }

      case '': {
        throw FabrivalSyntaxError.unterminatedString(location);
      }

      default: {
        throw FabrivalSyntaxError.invalidEscape(c, location);
      }
    }
  }

  //
  // Static members
  //

  /**
   * @type {Map<string, string>} The one-character escapes, from the character
   * after the backslash to the text it stands for.
   */
  static #SIMPLE_ESCAPES = new Map([
    ['\\', '\\'], ['"', '"'], ['n', '\n'], ['t', '\t'], ['r', '\r'],
    ['e', '\x1b']
  ]);

  /**
   * Gets the code point of a character if it is an ASCII control character
   * that may not appear raw in a string: `U+0000` through `U+001F` and
   * `U+007F`, other than newline, carriage return, and tab.
   *
   * @param {string} char The character.
   * @returns {?number} Its code point if it is such a character, else
   *   `null`.
   */
  static #disallowedControlOf(char) {
    const cp = char.codePointAt(0) ?? 0;

    if ((char === '\n') || (char === '\r') || (char === '\t')) {
      return null;
    }

    return ((cp < 0x20) || (cp === 0x7f)) ? cp : null;
  }

  static {
    Object.freeze(this);
  }
}
