import { FlanArgError, FlanSyntaxError } from '@this/error';
import { BaseTokenizer } from '@this/lexer';
import { TextBuilder } from '@this/text-syntax';

/**
 * Tokenizer for the contents of a JSON string literal: `chars` runs and
 * `escape` sequences up to the `closeQuote`, with the stream positioned just
 * past the opening `"`. JSON's escapes are `\"`, `\\`, `\/`, `\b`, `\f`,
 * `\n`, `\r`, `\t`, and `\uXXXX`; an unescaped control character is an
 * error. A `\uXXXX` escape denotes one UTF-16 code unit, so two escapes in a
 * row which are the halves of a surrogate pair are read as one, for the pair's
 * one code point, and any other surrogate is itself.
 *
 * {@link #readString} reads a whole literal, both quotes included, with the
 * stream at the opening `"`, with the same scanning code as the tokens but
 * without making a token of each run and escape.
 */
export class JsonStringTokenizer extends BaseTokenizer {
  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * Reads a whole string literal, with the stream positioned at its opening
   * `"`, through its closing `"`, and returns the decoded string.
   *
   * @returns {string} The string's value.
   * @throws {FlanArgError} Thrown if the stream is not at a `"`.
   * @throws {FlanSyntaxError} Thrown if the text ends before the closing
   *   `"`, an escape is invalid, or a control character is present.
   */
  readString() {
    const stream = this._prot_stream;

    if (stream.peek() !== '"') {
      throw FlanArgError.streamNotAt('an opening `"`');
    }

    stream.advance();

    // Most strings are one run.
    const first = this.#scanChars();
    let   piece = this.#scanStop();

    if (piece === null) {
      return first;
    }

    const builder = new TextBuilder();

    builder.add(first);

    while (piece !== null) {
      builder.add(piece);
      builder.add(this.#scanChars());
      piece = this.#scanStop();
    }

    return builder.text;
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
   * @throws {FlanSyntaxError} Thrown at a control character.
   */
  #scanChars() {
    const stream = this._prot_stream;
    const result = this._prot_scanRun(JsonStringTokenizer.#CHARS_RUN_REGEX);
    const next   = stream.peek();

    if ((next !== '"') && (next !== '\\') && (next !== '')) {
      // The run stopped at a control character.
      throw FlanSyntaxError.jsonControlCharacter(stream.location);
    }

    return result;
  }

  /**
   * Scans what stops a run of characters that stand for themselves (see
   * {@link #scanChars}): the closing quote or an escape.
   *
   * @returns {?string} The text the escape stands for, or `null` for the
   *   closing quote, which is consumed.
   * @throws {FlanSyntaxError} Thrown at the end of the text.
   */
  #scanStop() {
    const stream = this._prot_stream;
    const c      = stream.peek();

    if (c === '"') {
      stream.advance();
      return null;
    } else if (c === '\\') {
      return this.#scanEscape();
    }

    // `#scanChars()` stops only at a quote, a backslash, or the end.
    throw FlanSyntaxError.unterminatedString(stream.location);
  }

  /**
   * Scans an escape sequence, or two which are the halves of a surrogate pair,
   * with the stream at the backslash. Every problem with an escape is located
   * at its backslash.
   *
   * @returns {string} The text it stands for, one code point.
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
        throw FlanSyntaxError.jsonInvalidUnicodeEscape(
          stream.locationAt(position));
      }

      const unit = parseInt(hex, 16);

      return ((unit >= 0xd800) && (unit <= 0xdbff))
        ? this.#scanTrail(unit)
        : String.fromCharCode(unit);
    } else if (c === '') {
      throw FlanSyntaxError.unterminatedString(stream.locationAt(position));
    }

    throw FlanSyntaxError.invalidEscape(
      stream.peekChar(1), stream.locationAt(position));
  }

  /**
   * Scans the trail half of a surrogate pair, if an escape for one is next,
   * with the stream just past the escape of a lead surrogate. Anything else is
   * left where it is.
   *
   * @param {number} lead The lead surrogate.
   * @returns {string} The pair, or the lead surrogate alone.
   */
  #scanTrail(lead) {
    const stream = this._prot_stream;

    if ((stream.peek() === '\\') && (stream.peek(1) === 'u')) {
      const hex = stream.lookAhead(() => {
        stream.advance(2);
        return stream.match(JsonStringTokenizer.#FOUR_HEX_DIGITS_REGEX, 4);
      });

      const unit = (hex === null) ? 0 : parseInt(hex, 16);

      if ((unit >= 0xdc00) && (unit <= 0xdfff)) {
        stream.advance(6);
        return String.fromCharCode(lead, unit);
      }
    }

    return String.fromCharCode(lead);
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
