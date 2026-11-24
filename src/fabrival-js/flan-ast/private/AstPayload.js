import {
  BaseFabricValue, FabricArray, FabricInt, FabricRecord, FabricString,
  FabricSymbol
} from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

/**
 * @typedef {{ path: string, start: number, length: number }} FlanSpan
 * Where a node's source text is, per the manual's page on Flan AST types:
 * the source's path, and the node's first code point and its length in code
 * points, counted from the start of the source.
 */

/**
 * Helpers for making the payloads of the Flan AST types, per the manual's
 * page on them: each node is an instance whose tag is in the
 * `core.flan.ast` namespace and whose payload is a record of its fields,
 * with an optional `span`.
 */
export class AstPayload {
  //
  // Static members
  //

  /** @type {string} The tag namespace of the Flan AST types. */
  static NAMESPACE = 'core.flan.ast';

  /**
   * Makes an `array` of values.
   *
   * @param {ReadonlyArray<BaseFabricValue>} items The elements.
   * @returns {FabricArray} The array.
   */
  static array(items) {
    return new FabricArray(items);
  }

  /**
   * Makes an `int` from a JS number.
   *
   * @param {number} value The value, a safe integer.
   * @returns {FabricInt} The `int`.
   */
  static int(value) {
    return new FabricInt(BigInt(value));
  }

  /**
   * Makes a payload: a record of the given fields, and `span` if there is
   * one.
   *
   * @param {Array<[string, BaseFabricValue]>} fields The fields.
   * @param {?FlanSpan} span The span, or `null` for none.
   * @returns {FabricRecord} The payload.
   */
  static payload(fields, span) {
    return new FabricRecord((span === null)
      ? fields
      : [...fields, ['span', AstPayload.#spanValue(span)]]);
  }

  /**
   * Checks a span given to a node's constructor, and makes the frozen copy
   * the node keeps.
   *
   * @param {*} span The span, or `null` (or `undefined`) for none.
   * @returns {?FlanSpan} The span, or `null` for none.
   */
  static spanOf(span) {
    if ((span === null) || (span === undefined)) {
      return null;
    }

    const { path, start, length } = span;

    if ((typeof path !== 'string') || !AstPayload.#isCount(start)
        || !AstPayload.#isCount(length)) {
      throw FabrivalArgumentError.mustBe('span',
        '`{ path: string, start: number, length: number }`, counts whole and '
        + 'not negative');
    }

    return Object.freeze({ path, start, length });
  }

  /**
   * Makes a `string`.
   *
   * @param {string} value The string.
   * @returns {FabricString} The `string`.
   */
  static string(value) {
    return new FabricString(value);
  }

  /**
   * Makes a `symbol`.
   *
   * @param {string} name The symbol's string.
   * @returns {FabricSymbol} The `symbol`.
   */
  static symbol(name) {
    return new FabricSymbol(name);
  }

  /**
   * Makes the tag of a Flan AST type: `core.flan.ast.<name>@1`.
   *
   * @param {string} name The type's name.
   * @returns {FabricSymbol} The tag.
   */
  static tag(name) {
    return new FabricSymbol(`${AstPayload.NAMESPACE}.${name}@1`);
  }

  /**
   * Indicates whether a value is a whole, non-negative, safe JS number.
   *
   * @param {*} value The value.
   * @returns {boolean} `true` iff it is.
   */
  static #isCount(value) {
    return Number.isSafeInteger(value) && (value >= 0);
  }

  /**
   * Makes the `span` field's value.
   *
   * @param {FlanSpan} span The span.
   * @returns {FabricRecord} The record.
   */
  static #spanValue(span) {
    return new FabricRecord([
      ['length', AstPayload.int(span.length)],
      ['path',   AstPayload.string(span.path)],
      ['start',  AstPayload.int(span.start)]
    ]);
  }

  static {
    Object.freeze(this);
  }
}
