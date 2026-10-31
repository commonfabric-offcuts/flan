import { JsonReader, JsonTokenizer } from '@this/codec-json';
import { FabrivalSyntaxError } from '@this/error';
import { CharStream } from '@this/lexer';

import { Fvj1Decoder } from '#p/Fvj1Decoder';
import { Fvj1Util } from '#p/Fvj1Util';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/**
 * Parser for the FVJ1 encoding: `fvj1:` followed by JSON, as the manual's
 * `fvj1.md` specifies and the `labs` project's `3-json-encoding.md` defines.
 * Use the static methods {@link #parseOne} and {@link #parseStream}; an
 * instance is the state of one parse. JSON whitespace may surround each
 * encoded value, including between the prefix and the JSON.
 */
export class Fvj1Parser {
  /** @type {CharStream} The stream over the text. */
  #stream;

  /** @type {JsonReader} The JSON reader over the stream. */
  #reader;

  /**
   * Constructs an instance.
   *
   * @param {string|Iterator<string>} source The text to parse, or an iterator
   *   of chunks delivering it; see {@link CharStream}.
   * @param {?string} [path] The file path or other designation of the source
   *   (such as `stdin`), carried into syntax errors' locations; `null` if the
   *   source has no name.
   */
  constructor(source, path = null) {
    this.#stream = new CharStream(source, path);
    this.#reader = new JsonReader(new JsonTokenizer(this.#stream));
  }

  /**
   * Parses the whole text as a series of zero or more encoded values,
   * yielding each as it is parsed. A syntax error is thrown from the iterator
   * at the point it is found, after all earlier values have been yielded.
   *
   * @yields {BaseFabricValue} Each value, in order.
   */
  *parseAll() {
    for (;;) {
      this.#skipWhitespace();

      if (this.#stream.atEnd) {
        return;
      }

      yield this.#parseValue();
    }
  }

  /**
   * Parses the whole text, which must contain exactly one encoded value
   * (with JSON whitespace allowed around it).
   *
   * @returns {BaseFabricValue} The value.
   * @throws {FabrivalSyntaxError} Thrown if the text is not exactly one
   *   encoded value.
   */
  parseExactlyOne() {
    this.#skipWhitespace();

    if (this.#stream.atEnd) {
      throw FabrivalSyntaxError.noValue(this.#stream.location);
    }

    const result = this.#parseValue();
    const next   = this.#reader.tokenizer.next();

    if (next.kind !== 'end') {
      throw FabrivalSyntaxError.unexpectedToken(
        next.text, 'end of input after the value', next.location);
    }

    return result;
  }

  /**
   * Parses one encoded value, with the stream at its `fvj1:` prefix.
   *
   * @returns {BaseFabricValue} The value.
   */
  #parseValue() {
    const stream = this.#stream;

    if (!stream.startsWith(Fvj1Util.PREFIX)) {
      throw FabrivalSyntaxError.fvj1PrefixMissing(stream.location);
    }

    stream.advance(Fvj1Util.PREFIX.length);

    return Fvj1Decoder.decode(this.#reader.readValue());
  }

  /**
   * Skips JSON whitespace at the stream's current position.
   */
  #skipWhitespace() {
    const stream = this.#stream;

    while (/[ \t\n\r]/.test(stream.peek())) {
      stream.advance();
    }
  }

  //
  // Static members
  //

  /**
   * Parses text which must contain exactly one encoded value (with JSON
   * whitespace allowed around it).
   *
   * @param {string|Iterator<string>} source The text, or an iterator of
   *   chunks delivering it.
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @returns {BaseFabricValue} The value.
   */
  static parseOne(source, path = null) {
    return new Fvj1Parser(source, path).parseExactlyOne();
  }

  /**
   * Parses text as a series of zero or more encoded values, yielding each as
   * it is parsed. A syntax error is thrown from the iterator at the point it
   * is found, after all earlier values have been yielded.
   *
   * @param {string|Iterator<string>} source The text, or an iterator of
   *   chunks delivering it.
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @returns {object} Iterator over the values, in order.
   */
  static parseStream(source, path = null) {
    return new Fvj1Parser(source, path).parseAll();
  }

  static {
    Object.freeze(this);
  }
}
