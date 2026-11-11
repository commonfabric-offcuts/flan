import {
  FabricArray, FabricBoolean, FabricFloat, FabricNull, FabricRecord,
  FabricString
} from '@this/data-model';
import { FabrivalInternalError, FabrivalSyntaxError } from '@this/error';
import { CharStream } from '@this/lexer';
import { StackOverflow } from '@this/util';

import { BaseJsonTokenizer } from '#p/BaseJsonTokenizer';
import { JsonNode } from '#x/JsonNode';
import { JsonReader } from '#x/JsonReader';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/**
 * Base class for the parsers of plain JSON text and its relatives into
 * values, as the manual's `json.md` specifies: the whole of the reading is
 * here, and a concrete subclass says only which tokenizer, and so which
 * grammar between tokens, it reads with. Use the static methods
 * {@link #parseOne} and {@link #parseStream} of a concrete subclass; an
 * instance is the state of one parse.
 *
 * Every JSON number becomes a `float`, since JSON has one kind of number and
 * that is it; nothing is ever read as an `integer`. Every object becomes a
 * `record` and every array an `array`. There is no mapping for any other
 * type, so none is attempted: death before confusion. So the JSON nests
 * exactly as the value does, and the reader (`JsonReader`) holds it to
 * `BaseFabricValue.MAX_DEPTH` levels as it reads.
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
   *   (such as `stdin`), carried into syntax errors' locations; `null` if the
   *   source has no name.
   * @param {{ errors?: string }} [options] The read options; see
   *   `CharStream.optionsFrom()`.
   */
  constructor(source, path = null, options = {}) {
    this.#stream = new CharStream(source, path, options);
    this.#reader = new JsonReader(this._impl_newTokenizer(this.#stream));
  }

  /**
   * Parses the whole text as a series of zero or more values, one after
   * another with the grammar's whitespace (and comments, if it has them)
   * between, yielding each as it is parsed. A syntax error is thrown from
   * the iterator at the point it is found, after all earlier values have
   * been yielded.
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

      yield this.#readValue();
    }
  }

  /**
   * Parses the whole text, which must contain exactly one value (with the
   * grammar's whitespace allowed around it).
   *
   * @returns {BaseFabricValue} The value.
   * @throws {FabrivalSyntaxError} Thrown if the text is not exactly one
   *   value.
   */
  parseExactlyOne() {
    const tokenizer = this.#reader.tokenizer;

    this.#stream.beginValue();

    if (tokenizer.atEnd()) {
      throw FabrivalSyntaxError.noValue(tokenizer.next().location);
    }

    const result = this.#readValue();
    const next   = tokenizer.next();

    if (next.kind !== 'end') {
      throw FabrivalSyntaxError.unexpectedToken(
        next.text, 'end of input after the value', next.location);
    }

    return result;
  }

  /**
   * Reads and decodes one value. This is where every value is read from, so
   * it is where the engine's stack overflow, if a caller leaves too little
   * of the stack for the value, becomes a syntax error.
   *
   * @returns {BaseFabricValue} The value.
   */
  #readValue() {
    try {
      return BaseJsonParser.#decode(this.#reader.readValue());
    } catch (e) {
      throw StackOverflow.translate(
        e, () => FabrivalSyntaxError.nestingOutOfStack(this.#stream.location));
    }
  }

  /**
   * Makes the tokenizer this parser reads with, which is what defines the
   * grammar between tokens.
   *
   * @abstract
   * @param {CharStream} stream_unused The stream to tokenize.
   * @returns {BaseJsonTokenizer} The tokenizer.
   */
  _impl_newTokenizer(stream_unused) {
    throw FabrivalInternalError.abstractMethod('_impl_newTokenizer');
  }

  //
  // Static members
  //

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
   * parsed. A syntax error is thrown from the iterator at the point it is
   * found, after all earlier values have been yielded.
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
   * class comment.
   *
   * @param {JsonNode} node The node.
   * @returns {BaseFabricValue} The value.
   */
  static #decode(node) {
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

      // Each container is decoded with a plain loop, which costs no stack
      // per level beyond this method's own frame.
      case 'array': {
        const items   = node.items;
        const builder = new FabricArray.Builder();
        for (let i = 0; i < items.length; i++) {
          builder.addElement(BaseJsonParser.#decode(items[i]));
        }
        return builder.build();
      }

      case 'object': {
        const entries    = node.entries;
        const properties = [];
        for (let i = 0; i < entries.length; i++) {
          const entry = entries[i];
          properties.push([entry.key, BaseJsonParser.#decode(entry.value)]);
        }
        return new FabricRecord(properties);
      }
    }

    throw FabrivalInternalError.unexpectedTypeName(node.kind);
  }

  static {
    Object.freeze(this);
  }
}
