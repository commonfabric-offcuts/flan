import { FabricRecord } from '@this/data-model';
import { FabrivalRuntimeError } from '@this/error';

import { Evaluation } from '#p/Evaluation';
import { SpreadExec } from '#p/SpreadExec';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * The executable form of a `Construction`: what evaluating a record
 * construction does, which is to evaluate its entries, left to right, each
 * once, and build the record. A computed key's value must be a `symbol` or a
 * `string`, and an error says what a value was for. One of the internal
 * objects that `Translator` makes from a parsed program or expression.
 *
 * The parts are a `Construction`'s entries, each translated, with a
 * `VoidEntry` as `null`: each a spread or a `[key, value]` pair, the key a
 * plain string (the key's name) or an expression, and the value an
 * expression or `null` for `void`.
 */
export class ConstructionExec {
  /** @type {ReadonlyArray<*>} The parts, as described in the class header. */
  #parts;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {Array<*>} parts The parts, as described in the class header.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   */
  constructor(parts, span) {
    this.#parts = Object.freeze([...parts]);
    this.#span  = span;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {?FlanSpan} The span an error about this construction carries,
   * or `null` if it has none.
   */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates the parts in the given environment, left to right, and builds
   * the record. A construction always produces a value. A runtime error
   * carries the span of the innermost node which has one: the part's, if a
   * part failed, and otherwise this construction's.
   *
   * @param {Environment} env The environment.
   * @returns {BaseFabricValue} The record built.
   * @throws {FabrivalRuntimeError} Thrown if a part fails, produces no
   *   value, or produces a value of a type its place does not take.
   */
  evaluateElseNull(env) {
    try {
      return this.#buildRecord(env);
    } catch (e) {
      throw FabrivalRuntimeError.withSpan(e, this.#span);
    }
  }

  /**
   * Builds a record from the parts.
   *
   * @param {Environment} env The environment.
   * @returns {FabricRecord} The record.
   */
  #buildRecord(env) {
    const properties = new Map();

    for (const entry of this.#parts) {
      if (entry instanceof SpreadExec) {
        const record = /** @type {FabricRecord} */ (entry.evaluate(env));

        for (const [key, value] of record.entries()) {
          properties.set(key, value);
        }
        continue;
      }

      // A computed key takes only a `symbol` or a `string`, so it always
      // names a key.
      const [key, value] = entry;
      const keyName      = (typeof key === 'string')
        ? key
        : /** @type {string} */ (FabricRecord.keyNameElseNull(
          Evaluation.typedValueOf(
            key, env, 'record key', ConstructionExec.#KEY_TYPES)));

      if (value === null) {
        properties.delete(keyName);
      } else {
        properties.set(keyName, Evaluation.valueOf(value, env, 'a record value'));
      }
    }

    return new FabricRecord([...properties]);
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} The types a computed record key may be. */
  static #KEY_TYPES = Object.freeze(['symbol', 'string']);

  static {
    Object.freeze(this);
  }
}
