import {
  FabricArray, FabricBoolean, FabricFloat, FabricNull, FabricRecord,
  FabricString, FabricSymbol
} from '@this/data-model';
import { FlanInternalError, FlanSyntaxError } from '@this/error';
import { CharStream } from '@this/lexer';

import { BaseJsonTokenizer } from '#p/BaseJsonTokenizer';
import { JsonDecodeFrame } from '#p/JsonDecodeFrame';
import { JsonNode } from '#x/JsonNode';
import { JsonReader } from '#x/JsonReader';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {InstanceType<typeof FabricArray.Builder>} ArrayBuilder */

/**
 * Base class for the parsers of plain JSON text and its relatives into
 * values, as the manual's `json.md` specifies: the whole of the reading is
 * here, and a concrete subclass specifies only which tokenizer, and so which
 * grammar between tokens, it reads with. Use the static methods
 * {@link #parseOne} and {@link #parseStream} of a concrete subclass; an
 * instance is the state of one parse.
 *
 * Every JSON number becomes a `float`, since JSON has one kind of number and
 * that is it; nothing is ever read as an `int`. Every object becomes a
 * `record` and every array an `array`. There is no mapping for any other
 * type, so none is attempted: death before confusion.
 *
 * The entry points take the read options of `@this/lexer`'s `CharStream`, of
 * which `errors` chooses between `located` errors (the default) and
 * `minimal` ones; well-formed text is read the same way either way.
 */
export class BaseJsonParser {
  /** @type {CharStream} The stream over the text. */
  #stream;

  /** @type {JsonReader} The reader over the stream. */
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
    this.#reader = new JsonReader(this._impl_newTokenizer(this.#stream));
  }

  //
  // Subclass contract
  //

  /**
   * Makes the tokenizer this parser reads with, which is what defines the
   * grammar between tokens.
   *
   * @abstract
   * @param {CharStream} stream_unused The stream to tokenize.
   * @returns {BaseJsonTokenizer} The tokenizer.
   */
  _impl_newTokenizer(stream_unused) {
    throw FlanInternalError.abstractMethod('_impl_newTokenizer');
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
   * Parses the whole text as a series of zero or more values, one after
   * another with the grammar's whitespace (and comments, if it has them)
   * between, yielding each as it is parsed. The iterator throws a syntax
   * error at the point where it finds one, after yielding all earlier
   * values.
   *
   * @yields {BaseFabricValue} Each value, in order.
   */
  *parseAll() {
    const tokenizer = this.#reader.tokenizer;

    for (;;) {
      this.#stream.beginValue();

      if (tokenizer.atEnd()) {
        return;
      }

      yield BaseJsonParser.#decode(this.#reader.readValue());
    }
  }

  /**
   * Parses the whole text, which must contain exactly one value (with the
   * grammar's whitespace allowed around it).
   *
   * @returns {BaseFabricValue} The value.
   * @throws {FlanSyntaxError} Thrown if the text is not exactly one
   *   value.
   */
  parseExactlyOne() {
    const tokenizer = this.#reader.tokenizer;

    this.#stream.beginValue();

    if (tokenizer.atEnd()) {
      throw FlanSyntaxError.noValue(tokenizer.next().location);
    }

    const result = BaseJsonParser.#decode(this.#reader.readValue());
    const next   = tokenizer.next();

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
   * consumes the whitespace (and comments, if the grammar has them) before
   * the value, and the value, and nothing after it (though it may have looked
   * past it, as far as the syntax needs to see where the value ends).
   * {@link #consumedLength} then says how much text that was.
   *
   * @returns {?BaseFabricValue} The value, or `null` if the text has none
   *   left (with only whitespace and comments before its end, if anything).
   */
  parseNext() {
    this.#stream.beginValue();

    return this.#reader.tokenizer.atEnd()
      ? null
      : BaseJsonParser.#decode(this.#reader.readValue());
  }

  //
  // Static members
  //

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
   *   units: the whitespace and comments before the value, and the value.
   */
  static parseNext(source, path = null, options = {}) {
    const parser = new this(source, path, options);
    const value  = parser.parseNext();

    return { value, length: parser.consumedLength };
  }

  /**
   * Parses text which must contain exactly one value (with the grammar's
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
    return new this(source, path, options).parseExactlyOne();
  }

  /**
   * Parses text as a series of zero or more values, yielding each as it is
   * parsed. The iterator throws a syntax error at the point where it finds
   * one, after yielding all earlier values.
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
    return new this(source, path, options).parseAll();
  }

  /**
   * Converts a JSON node to the value it denotes, per the mapping in the
   * class comment. We decode arrays and objects in a loop over a stack of
   * the ones being decoded, so that the depth decoded is bounded by memory,
   * not by the engine's call stack.
   *
   * @param {JsonNode} root The node.
   * @returns {BaseFabricValue} The value.
   */
  static #decode(root) {
    const scalar = BaseJsonParser.#scalarFrom(root);

    if (scalar !== null) {
      return scalar;
    }

    /** @type {Array<JsonDecodeFrame>} */
    const stack = [BaseJsonParser.#frameFor(root)];

    for (;;) {
      const frame   = stack[stack.length - 1];
      const node    = frame.node;
      const isArray = (node.kind === 'array');
      const count   = isArray ? node.items.length : node.entries.length;
      let   opened  = false;

      // We decode each scalar element or member in place, and push an array
      // or object, to decode it before the rest.
      while (frame.index < count) {
        const child = isArray
          ? node.items[frame.index]
          : node.entries[frame.index].value;
        const value = BaseJsonParser.#scalarFrom(child);

        if (value === null) {
          stack.push(BaseJsonParser.#frameFor(child));
          opened = true;
          break;
        }

        BaseJsonParser.#addTo(frame, value);
      }

      if (opened) {
        continue;
      }

      stack.pop();

      const value = isArray
        ? /** @type {ArrayBuilder} */ (frame.builder).build()
        : new FabricRecord(
          /** @type {Array<[string, BaseFabricValue]>} */ (frame.properties));

      if (stack.length === 0) {
        return value;
      }

      BaseJsonParser.#addTo(stack[stack.length - 1], value);
    }
  }

  /**
   * Adds the value of the next element or member to an array or object
   * being decoded.
   *
   * @param {JsonDecodeFrame} frame The array or object.
   * @param {BaseFabricValue} value The value.
   */
  static #addTo(frame, value) {
    if (frame.builder !== null) {
      frame.builder.addElement(value);
    } else {
      const entry = frame.node.entries[frame.index];
      const key   = entry.key;

      // A key is a symbol, so it is held to a symbol's limit.
      if (FabricSymbol.isTooLong(key)) {
        throw FlanSyntaxError.symbolTooLong(
          FabricSymbol.MAX_LENGTH, entry.keyLocation);
      }

      /** @type {Array<[string, BaseFabricValue]>} */ (frame.properties)
        .push([key, value]);
    }

    frame.index++;
  }

  /**
   * Makes the frame for decoding an array or object node.
   *
   * @param {JsonNode} node The node.
   * @returns {JsonDecodeFrame} The frame.
   */
  static #frameFor(node) {
    const frame = new JsonDecodeFrame(node);

    if (node.kind === 'array') {
      frame.builder = new FabricArray.Builder();
    } else {
      frame.properties = [];
    }

    return frame;
  }

  /**
   * Gets the value a scalar node denotes, per the mapping in the class
   * comment.
   *
   * @param {JsonNode} node The node.
   * @returns {?BaseFabricValue} The value, or `null` if the node is an array
   *   or object.
   */
  static #scalarFrom(node) {
    switch (node.kind) {
      case 'null': {
        return FabricNull.INSTANCE;
      }

      case 'boolean': {
        return FabricBoolean.from(node.value);
      }

      case 'number': {
        return new FabricFloat(node.value);
      }

      case 'string': {
        return new FabricString(node.value);
      }

      case 'array':
      case 'object': {
        return null;
      }
    }

    throw FlanInternalError.unexpectedTypeName(node.kind);
  }

  static {
    Object.freeze(this);
  }
}
