import { JsonReader, JsonTokenizer } from '@this/codec-json';
import { FlanSyntaxError } from '@this/error';
import { CharStream } from '@this/lexer';
import { FormatLimits } from '@this/util';

import { Fvj1Decoder } from '#p/Fvj1Decoder';
import { Fvj1Util } from '#p/Fvj1Util';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/**
 * Parser for the FVJ1 encoding: `fvj1:` followed by JSON, as the manual's
 * `fvj1.md` specifies and the `labs` project's specification defines
 * (`archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md`).
 * Use the static methods {@link #parseOne} and {@link #parseStream}; an
 * instance is the state of one parse. JSON whitespace may surround each
 * encoded value, including between the prefix and the JSON.
 *
 * The entry points take the read options of `@this/lexer`'s `CharStream`, of
 * which `errors` chooses between `located` errors (the default) and
 * `minimal` ones; well-formed text is read the same way either way. We
 * decode the JSON structure into values one value at a time, while that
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
   *   (such as `(stdin)`), carried into syntax errors' locations; `null` if the
   *   source has no name.
   * @param {{ errors?: string }} [options] The read options; see
   *   `CharStream.optionsFrom()`.
   */
  constructor(source, path = null, options = {}) {
    this.#stream = new CharStream(source, path, options);
    this.#reader = new JsonReader(
      new JsonTokenizer(this.#stream), Fvj1Parser.#MAX_JSON_DEPTH);
  }

  //
  // Instance members
  //

  /**
   * @returns {number} How much of the text has been consumed, in UTF-16 code
   * units from its start.
   */
  get consumedLength() {
    return this.#stream.position;
  }

  /**
   * @returns {number} The earliest position this parser can still rewind to,
   * in UTF-16 code units from the text's start.
   */
  get rewindFloor() {
    return this.#stream.rewindFloor;
  }

  /**
   * Parses the whole text as a series of zero or more encoded values,
   * yielding each as it is parsed. The iterator throws a syntax error at the
   * point where it finds one, after yielding all earlier values.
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
   * @throws {FlanSyntaxError} Thrown if the text is not exactly one
   *   encoded value.
   */
  parseExactlyOne() {
    this.#stream.beginValue();
    this.#skipWhitespace();

    if (this.#stream.atEnd) {
      throw FlanSyntaxError.noValue(this.#stream.location);
    }

    const result = this.#parseValue();
    const next   = this.#reader.tokenizer.next();

    if (next.kind !== 'end') {
      throw next.isCloser()
        ? FlanSyntaxError.unmatchedCloser(next.text, next.location)
        : FlanSyntaxError.unexpectedTokenAfter(
          next.text, 'the value', next.location);
    }

    return result;
  }

  /**
   * Parses the next value of a series, for a reader which takes the values
   * one at a time and may go on to read the text after one some other way:
   * consumes the JSON whitespace before the value, and the value, and nothing
   * after it (though it may have looked past it, as far as the syntax needs
   * to see where the value ends). {@link #consumedLength} then says how much
   * text that was.
   *
   * @returns {?BaseFabricValue} The value, or `null` if the text has none
   *   left (with only whitespace before its end, if anything).
   */
  parseNext() {
    this.#stream.beginValue();
    this.#skipWhitespace();

    return this.#stream.atEnd ? null : this.#parseValue();
  }

  /**
   * Parses one encoded value, with the stream at its `fvj1:` prefix.
   *
   * @returns {BaseFabricValue} The value.
   */
  #parseValue() {
    const stream = this.#stream;
    const prefix = Fvj1Util.PREFIX;

    // One character at a time, so as to read nothing past the first which
    // differs: what is there may be an error of its own, or not there yet.
    for (let i = 0; i < prefix.length; i++) {
      if (stream.peek(i) !== prefix[i]) {
        throw FlanSyntaxError.fvj1PrefixMissing(stream.location);
      }
    }

    stream.advance(prefix.length);

    return Fvj1Decoder.decode(this.#reader.readValue());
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

  /**
   * @type {number} The most levels of JSON nesting read: as many as a value of
   * `FormatLimits.MAX_DEPTH` levels can take, each level a record escaped with
   * `/object` (two JSON levels), and at the bottom a standard type whose state
   * is an object (two more). Deeper JSON encodes a deeper value, or is
   * malformed, so it is a syntax error as the JSON is read. A value within this
   * but deeper than `FormatLimits.MAX_DEPTH` is a syntax error as it is
   * decoded.
   */
  static #MAX_JSON_DEPTH = (2 * FormatLimits.MAX_DEPTH) + 2;

  /** @type {RegExp} Run regex for JSON whitespace. */
  static #WHITESPACE_RUN_REGEX = /[ \t\n\r]*/y;

  /**
   * Parses the next value of a series in text, as the instance method
   * `parseNext()` does, and says how much of the text it consumed, so that a
   * reader which takes the values one at a time knows where the next one
   * starts.
   *
   * @param {string|Iterator<string>} source The text, or an iterator of
   *   chunks delivering it (see `CharStream`).
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @param {{ errors?: string, origin?: object }} [options] The read
   *   options; see `CharStream.optionsFrom()`.
   * @returns {{ value: ?BaseFabricValue, length: number }} The value (`null`
   *   if there is none), and the length of the text consumed, in UTF-16 code
   *   units: the whitespace before the value, and the value.
   */
  static parseNext(source, path = null, options = {}) {
    const parser = new Fvj1Parser(source, path, options);
    const value  = parser.parseNext();

    return { value, length: parser.consumedLength };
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
   * it is parsed. The iterator throws a syntax error at the point where it
   * finds one, after yielding all earlier values.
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
