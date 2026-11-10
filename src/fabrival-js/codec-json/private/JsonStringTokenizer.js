import { FabrivalArgumentError, FabrivalSyntaxError } from '@this/error';
import { BaseTokenizer } from '@this/lexer';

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
 * stream at the opening `"`, with the same scanning code as the tokens but
 * without making a token of each run and escape.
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
      return this._prot_token('escape', this.#scanEscape());
    }

    return this._prot_token('chars', this.#scanChars());
  }

  /**
   * Scans a run of characters that stand for themselves (possibly empty),
   * stopping at a quote, a backslash, or the end of the text.
   *
   * @returns {string} The run.
   * @throws {FabrivalSyntaxError} Thrown at a control character.
   */
  #scanChars() {
    const stream = this._prot_stream;
    const result = this._prot_scanRun(JsonStringTokenizer.#CHARS_RUN_REGEX);
    const next   = stream.peek();

    if ((next !== '"') && (next !== '\\') && (next !== '')) {
      // The run stopped at a control character.
      throw FabrivalSyntaxError.jsonControlCharacter(stream.location);
    }

    return result;
  }

  /**
   * Scans an escape sequence, with the stream at the backslash. Every problem
   * with an escape is located at the backslash.
   *
   * @returns {string} The text it stands for.
   */
  #scanEscape() {
    const stream   = this._prot_stream;
    const position = stream.position;
    const c        = stream.peek(1);
    const simple   = JsonStringTokenizer.#SIMPLE_ESCAPES.get(c);

    if (simple !== undefined) {
      stream.advance(2);
      return simple;
    } else if (c === 'u') {
      stream.advance(2);

      const hex = stream.match(JsonStringTokenizer.#FOUR_HEX_DIGITS_REGEX, 4);

      if (hex === null) {
        throw FabrivalSyntaxError.jsonInvalidUnicodeEscape(
          stream.locationAt(position));
      }

      return String.fromCharCode(parseInt(hex, 16));
    } else if (c === '') {
      throw FabrivalSyntaxError.unterminatedString(stream.locationAt(position));
    }

    throw FabrivalSyntaxError.invalidEscape(c, stream.locationAt(position));
  }

  //
  // Static members
  //

  /**
   * @type {RegExp} Run regex for characters that stand for themselves: all
   * but a quote, a backslash, and the control characters `U+0000` through
   * `U+001F`. Written as the characters it takes: space through `U+FFFF`,
   * less `"` and `\\`.
   */
  static #CHARS_RUN_REGEX = /[ !#-[\]-\uffff]*/y;

  /** @type {RegExp} Matcher for the four hex digits of a `\u` escape. */
  static #FOUR_HEX_DIGITS_REGEX = /[0-9a-fA-F]{4}/y;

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
