import { JsonReader, JsonTokenizer } from '@this/codec-json';
import { BaseFabricValue } from '@this/data-model';
import { FabrivalSyntaxError } from '@this/error';
import { CharStream } from '@this/lexer';
import { StackOverflow } from '@this/util';

import { Fvj1Decoder } from '#p/Fvj1Decoder';
import { Fvj1Util } from '#p/Fvj1Util';

/**
 * Parser for the FVJ1 encoding: `fvj1:` followed by JSON, as the manual's
 * `fvj1.md` specifies and the `labs` project's `3-json-encoding.md` defines.
 * Use the static methods {@link #parseOne} and {@link #parseStream}; an
 * instance is the state of one parse. JSON whitespace may surround each
 * encoded value, including between the prefix and the JSON.
 *
 * The entry points take the read options of `@this/lexer`'s `CharStream`, of
 * which `errors` chooses between `located` errors (the default) and
 * `minimal` ones; well-formed text is read the same way either way. The
 * decoding of the JSON structure into values happens per value, while that
 * value's text is still kept, so its errors are located as well as the JSON
 * layer's are.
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
   * @param {{ errors?: string }} [options] The read options; see
   *   `CharStream.optionsFrom()`.
   */
  constructor(source, path = null, options = {}) {
    this.#stream = new CharStream(source, path, options);
    this.#reader = new JsonReader(
      new JsonTokenizer(this.#stream), Fvj1Parser.#maxJsonLevels());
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
      this.#stream.beginValue();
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
    this.#stream.beginValue();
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

    try {
      return Fvj1Decoder.decode(this.#reader.readValue());
    } catch (e) {
      throw StackOverflow.translate(
        e, () => FabrivalSyntaxError.nestingOutOfStack(stream.location));
    }
  }

  /**
   * Skips JSON whitespace at the stream's current position.
   */
  #skipWhitespace() {
    this.#stream.skipRun(Fvj1Parser.#WHITESPACE_RUN_REGEX);
  }

  //
  // Static members
  //

  /** @type {RegExp} Run regex for JSON whitespace. */
  static #WHITESPACE_RUN_REGEX = /[ \t\n\r]*/y;

  /**
   * Gets how many levels the JSON of an encoded value may nest: as deep as
   * the JSON of a value within `BaseFabricValue.MAX_DEPTH` can be, which
   * the decoder then holds to that limit. Each level of the value is at
   * most two of the JSON (a record wrapped in `/object`), and the deepest
   * point of a value is at most two more (a standard type's state object
   * inside its tagged form).
   *
   * @returns {number} The count.
   */
  static #maxJsonLevels() {
    return (2 * BaseFabricValue.MAX_DEPTH) + 2;
  }

  /**
   * Parses text which must contain exactly one encoded value (with JSON
   * whitespace allowed around it).
   *
   * @param {string|Iterator<string>} source The text, or an iterator of
   *   chunks delivering it.
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @param {{ errors?: string }} [options] The read options: `errors` is
   *   `located` (the default) or `minimal`; see `CharStream.optionsFrom()`.
   * @returns {BaseFabricValue} The value.
   */
  static parseOne(source, path = null, options = {}) {
    return new Fvj1Parser(source, path, options).parseExactlyOne();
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
   * @param {{ errors?: string }} [options] The read options: `errors` is
   *   `located` (the default) or `minimal`; see `CharStream.optionsFrom()`.
   * @returns {object} Iterator over the values, in order.
   */
  static parseStream(source, path = null, options = {}) {
    return new Fvj1Parser(source, path, options).parseAll();
  }

  static {
    Object.freeze(this);
  }
}
