import { FabrivalArgumentError, FabrivalSyntaxError } from '@this/error';
import { BaseTokenizer, Token } from '@this/lexer';


/** @typedef {import('@this/lexer').Mark} Mark */

/**
 * Tokenizer for the contents of a JSON string literal: `chars` runs and
 * `escape` sequences up to the `closeQuote`, with the stream positioned just
 * past the opening `"`. JSON's escapes are `\"`, `\\`, `\/`, `\b`, `\f`,
 * `\n`, `\r`, `\t`, and `\uXXXX`; an unescaped control character is an
 * error. A `\uXXXX` escape denotes one UTF-16 code unit, so a surrogate pair
 * written as two escapes forms one character and a lone surrogate stays
 * lone.
 *
 * {@link #readString} reads a whole literal, both quotes included, with the
 * stream at the opening `"`.
 */
export class JsonStringTokenizer extends BaseTokenizer {
  // @defaultConstructor

  /**
   * Reads a whole string literal, with the stream positioned at its opening
   * `"`, through its closing `"`, and returns the decoded string.
   *
   * @returns {string} The string's value.
   * @throws {FabrivalArgumentError} Thrown if the stream is not at a `"`.
   * @throws {FabrivalSyntaxError} Thrown if the text ends before the closing
   *   `"`, an escape is invalid, or a control character is present.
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
    } else if (c < ' ') {
      throw FabrivalSyntaxError.jsonControlCharacter(mark.location);
    }

    while (!stream.atEnd) {
      const next = stream.peek();

      if ((next === '"') || (next === '\\') || (next < ' ')) {
        break;
      }

      stream.advance();
    }

    const text = mark.textSince();

    return new Token('chars', text, text, mark.location);
  }

  /**
   * Scans an escape sequence, with the stream at the backslash. Every problem
   * with an escape is located at the backslash.
   *
   * @param {Mark} mark Mark at the backslash.
   * @returns {Token} The `escape` token.
   */
  #scanEscape(mark) {
    const stream   = this._prot_stream;
    const location = mark.location;
    const c        = stream.peek(1);
    const simple   = JsonStringTokenizer.#SIMPLE_ESCAPES.get(c);

    if (simple !== undefined) {
      stream.advance(2);
      return this._prot_token('escape', mark, simple);
    } else if (c === 'u') {
      stream.advance(2);

      let hex = '';
      for (let i = 0; i < 4; i++) {
        const digit = stream.peek();
        if (!/[0-9a-fA-F]/.test(digit)) {
          throw FabrivalSyntaxError.jsonInvalidUnicodeEscape(location);
        }
        hex += digit;
        stream.advance();
      }

      const unit = String.fromCharCode(parseInt(hex, 16));
      return this._prot_token('escape', mark, unit);
    } else if (c === '') {
      throw FabrivalSyntaxError.unterminatedString(location);
    }

    throw FabrivalSyntaxError.invalidEscape(c, location);
  }

  //
  // Static members
  //

  /**
   * @type {Map<string, string>} The one-character escapes, from the character
   * after the backslash to the text it stands for.
   */
  static #SIMPLE_ESCAPES = new Map([
    ['"', '"'], ['\\', '\\'], ['/', '/'], ['b', '\b'], ['f', '\f'],
    ['n', '\n'], ['r', '\r'], ['t', '\t']
  ]);

  static {
    Object.freeze(this);
  }
}
