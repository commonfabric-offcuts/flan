import { FlanArgError, FlanRuntimeError } from '@this/error';
import { FabricBreaker } from '@this/std-core';

import { BreakSignal } from '#p/BreakSignal';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * The executable form of the breaker of a `Block` which has one: what
 * evaluating such a block does, which is to make a new breaker, bind its name
 * to it, and evaluate the rest of the block, producing what the block
 * produces unless the breaker's `break` is called first, in which case it
 * produces what that call gives it. One of the internal objects that
 * `Translator` makes from a parsed expression; a block with no breaker is a
 * plain `BlockExec`, which makes none.
 *
 * A call of the breaker in tail position in the block (see `TailBreaks` in
 * `@this/flan-ast`) is evaluated as the block's result (`LocalBreakExec`);
 * one on a path the block's breaking values can take (see `BreakPaths`)
 * gives a breaking value (`BreakSignal`) for this block's target, which
 * comes back as the expression's value and is taken as what the block
 * produces, a breaking value for another block being handed on. When every
 * reference to the breaker is such a call, no breaker is made: the block is
 * evaluated with nothing bound, but the `iota` sequence number the breaker
 * would have taken is used up all the same, so that every later `iota` is
 * numbered as it would be.
 */
export class BreakerExec {
  /** @type {string} The name the breaker is bound to. */
  #name;

  /** @type {ExpressionExec} The expression. */
  #expr;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /** @type {boolean} Whether a breaker is made and bound. */
  #makesBreaker;

  /**
   * @type {?object} The target which this block's breaking values carry, or
   * `null` if none are given.
   */
  #target;

  /**
   * Constructs an instance.
   *
   * @param {string} name The name the breaker is bound to.
   * @param {ExpressionExec} expr The expression, translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   * @param {boolean} [makesBreaker] Whether a breaker is made and bound:
   *   `false` if nothing refers to it but calls evaluated without it.
   * @param {?object} [target] The target which this block's breaking values
   *   carry (see `BreakSignal.newTarget()`), or `null` if none are given.
   */
  constructor(name, expr, span, makesBreaker = true, target = null) {
    this.#name         = name;
    this.#expr         = expr;
    this.#span         = span;
    this.#makesBreaker = makesBreaker;
    this.#target       = target;
    Object.freeze(this);
  }

  /**
   * @returns {?FlanSpan} The span an error about this block carries (that
   * it produces `void` where one is required), or `null` if it has none.
   */
  get span() {
    return this.#span;
  }

  /**
   * Makes a new breaker, with the next `iota` of the environment's vat, and
   * evaluates the expression with the name bound to it. An escape by this
   * breaker, while the expression is being evaluated, ends that evaluation;
   * anything else thrown, an error or an escape by another breaker, goes on
   * out. A breaking value for this block is taken as what it produces.
   * Once this returns, the breaker is finished.
   *
   * @param {Environment} env The environment, which must be of a vat.
   * @returns {?BaseFabricValue} What the escape or the breaking value gives,
   *   if the breaker's `break` is called; otherwise what the expression
   *   produces (a breaking value for another block included); `null` for
   *   `void`.
   * @throws {FlanRuntimeError} Thrown if the expression fails.
   */
  evaluateElseNull(env) {
    const iotaFactory = env.iotaFactory;

    if (iotaFactory === null) {
      throw FlanArgError.mustBe('env', 'an environment of a vat');
    }

    if (!this.#makesBreaker) {
      // The sequence number the breaker would take, used up.
      iotaFactory.makeIota();

      try {
        return this.#taken(this.#expr.evaluateElseNull(env));
      } catch (e) {
        throw FlanRuntimeError.withSpan(e, this.#span);
      }
    }

    const breaker = new FabricBreaker(iotaFactory.makeIota(), this.#name);

    try {
      return this.#taken(
        this.#expr.evaluateElseNull(env.with(this.#name, breaker)));
    } catch (e) {
      const broken = breaker.breakOf(e);

      if (broken !== null) {
        return broken.value;
      }

      throw FlanRuntimeError.withSpan(e, this.#span);
    } finally {
      breaker.finish();
    }
  }

  /**
   * What the block produces, given what its expression produced: the value
   * of a breaking value for this block; otherwise the value itself.
   *
   * @param {?BaseFabricValue} value What the expression produced.
   * @returns {?BaseFabricValue} What the block produces.
   */
  #taken(value) {
    const target = this.#target;

    if ((target !== null) && (value instanceof BreakSignal)
        && (/** @type {BreakSignal} */ (value).target === target)) {
      return /** @type {BreakSignal} */ (value).value;
    }

    return value;
  }

  static {
    Object.freeze(this);
  }
}
