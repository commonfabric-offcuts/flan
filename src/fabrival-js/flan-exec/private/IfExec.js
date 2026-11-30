import { FabricBoolean } from '@this/data-model';
import { FabrivalRuntimeError } from '@this/error';

import { Evaluation } from '#p/Evaluation';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * The executable form of an `If`: what evaluating an `if` does, which is to
 * evaluate its test, which must produce a `boolean`, and then the branch the
 * test chooses, and nothing else. One of the internal objects that
 * `Translator` makes from a parsed expression.
 */
export class IfExec {
  /** @type {ExpressionExec} The test. */
  #test;

  /** @type {ExpressionExec} The branch for a `true` test. */
  #then;

  /** @type {?ExpressionExec} The branch for a `false` test, or `null`. */
  #else;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {ExpressionExec} test The test, translated.
   * @param {ExpressionExec} thenBranch The branch for a `true` test,
   *   translated.
   * @param {?ExpressionExec} elseBranch The branch for a `false` test,
   *   translated, or `null` for none.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   */
  constructor(test, thenBranch, elseBranch, span) {
    this.#test = test;
    this.#then = thenBranch;
    this.#else = elseBranch;
    this.#span = span;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {?FlanSpan} The span an error about this `if` carries (that it
   * produces no value where one is required), or `null` if it has none.
   */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates the test in the given environment, then the branch it
   * chooses. An error in the test or the branch is that expression's own; a
   * test which produces no value, or a value other than a `boolean`, is an
   * error located at the test.
   *
   * @param {Environment} env The environment.
   * @returns {?BaseFabricValue} What the chosen branch produces, or `null`
   *   if it produces no value (or the test is `false` and there is no
   *   `else`).
   * @throws {FabrivalRuntimeError} Thrown if the test or the chosen branch
   *   fails, or the test is not a `boolean`.
   */
  evaluateElseNull(env) {
    try {
      const test  = this.#test;
      const value = Evaluation.valueOf(test, env, IfExec.#TEST_USE);

      if (!(value instanceof FabricBoolean)) {
        throw FabrivalRuntimeError.withSpan(
          FabrivalRuntimeError.partWrongType(
            IfExec.#TEST_PART, 'boolean', value.typeName),
          test.span);
      }

      if (value.value) {
        return this.#then.evaluateElseNull(env);
      }

      return (this.#else === null) ? null : this.#else.evaluateElseNull(env);
    } catch (e) {
      throw FabrivalRuntimeError.withSpan(e, this.#span);
    }
  }

  //
  // Static members
  //

  /** @type {string} The test's name, for a type error. */
  static #TEST_PART = 'if test';

  /** @type {string} What the test's value is for, for a no-value error. */
  static #TEST_USE = 'an if test';

  static {
    Object.freeze(this);
  }
}
