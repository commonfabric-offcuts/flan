import { FlanArgError, FlanRuntimeError } from '@this/error';
import { FabricBreaker } from '@this/std-core';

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
 * When every reference to the breaker is a call of it in tail position in the
 * block (see `TailBreaks` in `@this/flan-ast`), which the translation then
 * evaluates as the block's result (`TailBreakExec`), no breaker is made:
 * the block is evaluated with nothing bound, but the `iota` sequence number
 * the breaker would have taken is used up all the same, so that every later
 * `iota` is numbered as it would be.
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
   * Constructs an instance.
   *
   * @param {string} name The name the breaker is bound to.
   * @param {ExpressionExec} expr The expression, translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   * @param {boolean} [makesBreaker] Whether a breaker is made and bound:
   *   `false` if nothing refers to it but calls evaluated in tail position.
   */
  constructor(name, expr, span, makesBreaker = true) {
    this.#name         = name;
    this.#expr         = expr;
    this.#span         = span;
    this.#makesBreaker = makesBreaker;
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
   * out. Once this returns, the breaker is finished.
   *
   * @param {Environment} env The environment, which must be of a vat.
   * @returns {?BaseFabricValue} What the escape gives, if the breaker's
   *   `break` is called; otherwise what the expression produces; `null` for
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
        return this.#expr.evaluateElseNull(env);
      } catch (e) {
        throw FlanRuntimeError.withSpan(e, this.#span);
      }
    }

    const breaker = new FabricBreaker(iotaFactory.makeIota(), this.#name);

    try {
      return this.#expr.evaluateElseNull(env.with(this.#name, breaker));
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

  static {
    Object.freeze(this);
  }
}
