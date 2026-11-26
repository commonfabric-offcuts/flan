import { FabrivalRuntimeError } from '@this/error';

import { Evaluation } from '#p/Evaluation';

/** @typedef {import('@this/data-model').FabricInt} FabricInt */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * The executable form of a `Holes`: what a run of holes in an array
 * construction does, which is to evaluate its count and check that it is a
 * positive `int`; the `ConstructionExec` it is in adds the holes. One of the
 * internal objects that `Translator` makes from a parsed program or
 * expression.
 */
export class HolesExec {
  /** @type {ExpressionExec} The count, translated. */
  #count;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {ExpressionExec} count The count, translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   */
  constructor(count, span) {
    this.#count = count;
    this.#span  = span;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Evaluates the count in the given environment.
   *
   * @param {Environment} env The environment.
   * @returns {bigint} The count, positive.
   * @throws {FabrivalRuntimeError} Thrown if the count fails, produces no
   *   value, or produces anything but a positive `int`.
   */
  countIn(env) {
    try {
      const count = /** @type {FabricInt} */ (Evaluation.typedValueOf(
        this.#count, env, HolesExec.#NAME, HolesExec.#TYPES)).value;

      if (count < 1n) {
        throw FabrivalRuntimeError.withSpan(
          FabrivalRuntimeError.holeCountNotPositive(), this.#count.span);
      }

      return count;
    } catch (e) {
      throw FabrivalRuntimeError.withSpan(e, this.#span);
    }
  }

  //
  // Static members
  //

  /** @type {string} The count's place, as an error message names it. */
  static #NAME = 'hole count';

  /** @type {ReadonlyArray<string>} The types a count may be. */
  static #TYPES = Object.freeze(['int']);

  static {
    Object.freeze(this);
  }
}
