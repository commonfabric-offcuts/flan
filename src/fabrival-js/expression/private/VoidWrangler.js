import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#x/Environment').Environment} Environment */
/** @typedef {import('#x/Expression').Expression} Expression */

/**
 * A `void` wrangler, per the manual's Flan page: two or more expressions with
 * a `??` between each and the next, `a ?? b ?? c`. It produces what the first
 * of them to produce a value produces, evaluating them left to right and none
 * after that one; if none produces a value, it produces none. The expressions
 * after the first are the **alternatives**. It holds the expressions, and the
 * source text of each alternative, for errors.
 *
 * `a ?? b ?? c` means `a ?? (b ?? c)`, and an instance holds the three
 * expressions side by side: the first to produce a value is the same either
 * way, and an error in `c` is reported as in one alternative, not in two.
 */
export class VoidWrangler {
  /** @type {ReadonlyArray<Expression>} The expressions, two or more. */
  #operands;

  /**
   * @type {ReadonlyArray<string>} The source text of each alternative: of
   * each of {@link #operands} but the first, in order.
   */
  #texts;

  /**
   * Constructs an instance.
   *
   * @param {Array<Expression>} operands The expressions, two or more.
   * @param {Array<string>} texts The source text of each alternative: of
   *   each of `operands` but the first, in order.
   */
  constructor(operands, texts) {
    // Not `instanceof`, which would make an import cycle.
    if (!Array.isArray(operands) || (operands.length < 2)
        || !operands.every((o) => typeof o?.evaluateElseNull === 'function')) {
      throw FabrivalArgumentError.mustBe(
        'operands', 'Array<Expression> of two or more');
    } else if (!Array.isArray(texts) || (texts.length !== (operands.length - 1))
        || !texts.every((t) => typeof t === 'string')) {
      throw FabrivalArgumentError.mustBe(
        'texts', 'Array<string>, one for each operand but the first');
    }

    this.#operands = Object.freeze([...operands]);
    this.#texts    = Object.freeze([...texts]);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {ReadonlyArray<string>} The names of the variables the
   * expressions refer to, as {@link Expression#freeVariables} gives them,
   * each once, in order of first appearance; frozen.
   */
  get freeVariables() {
    const names = new Set();

    for (const operand of this.#operands) {
      for (const name of operand.freeVariables) {
        names.add(name);
      }
    }

    return Object.freeze([...names]);
  }

  /** @returns {ReadonlyArray<Expression>} The expressions, two or more. */
  get operands() {
    return this.#operands;
  }

  /**
   * @returns {ReadonlyArray<string>} The source text of each alternative: of
   * each of {@link #operands} but the first, in order.
   */
  get texts() {
    return this.#texts;
  }

  /**
   * Evaluates the expressions in the given environment, left to right, up to
   * the first which produces a value, which is the result. An error in the
   * first expression is that expression's own; one in an alternative is
   * wrapped in an error that names the alternative.
   *
   * @param {Environment} env The environment.
   * @returns {?BaseFabricValue} The result, or `null` if no expression
   *   produces a value.
   * @throws {FabrivalRuntimeError} Thrown if an expression which is evaluated
   *   fails.
   */
  evaluateElseNull(env) {
    const operands = this.#operands;
    let   result   = operands[0].evaluateElseNull(env);

    for (let i = 1; (result === null) && (i < operands.length); i++) {
      try {
        result = operands[i].evaluateElseNull(env);
      } catch (e) {
        if (e instanceof FabrivalRuntimeError) {
          throw FabrivalRuntimeError.inPart(
            VoidWrangler.ALTERNATIVE_NAME, this.#texts[i - 1], e);
        }
        throw e;
      }
    }

    return result;
  }

  //
  // Static members
  //

  /**
   * @type {string} What an alternative is called in an error which names
   * one.
   */
  static ALTERNATIVE_NAME = '`??` alternative';

  /** @type {string} The operator, as written. */
  static OPERATOR = '??';

  static {
    Object.freeze(this);
  }
}
