import { SystemIotas } from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { FabricBreaker } from '@this/std-core';

import { BreakSignal } from '#p/BreakSignal';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/flan-ast').VarId} VarId */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */

/**
 * The executable form of the breaker of a `Block` which has one: what
 * evaluating such a block does, which is to make a new breaker, store it in
 * its local slot in `frame.locals`, and evaluate the rest of the block,
 * producing what the block produces unless the breaker's `break` is called
 * first, in which case it produces what that call gives it. One of the
 * internal objects that `Translator` makes from a parsed expression; a block
 * with no breaker is a plain `BlockExec`, which makes none.
 *
 * A call of the breaker in tail position in the block (see `TailBreaks` in
 * `@this/flan-ast`) is evaluated as the block's result (`LocalBreakExec`);
 * one on a path the block's breaking values can take (see `BreakPaths`)
 * gives a breaking value (`BreakSignal`) for this block's target, which
 * comes back as the expression's value and is taken as what the block
 * produces, a breaking value for another block being handed on. When every
 * reference to the breaker is such a call, no breaker is made: no local slot
 * is allocated. One which is made, and is referred to only to call its `break`,
 * no program can reach, so it takes no `iota` sequence number either.
 */
export class BreakerExec {
  /** @type {VarId} The id the breaker is bound to, for errors. */
  #id;

  /**
   * @type {number} The local slot index in `frame.locals` where the breaker is
   * stored, or `-1` when no breaker is made.
   */
  #slot;

  /** @type {ExpressionExec} The expression. */
  #expr;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /**
   * @type {?object} The target which this block's breaking values carry, or
   * `null` if none are given.
   */
  #target;

  /** @type {boolean} Whether no program can reach the breaker. */
  #isInternal;

  /**
   * Constructs an instance.
   *
   * @param {VarId} id The id the breaker is bound to.
   * @param {ExpressionExec} expr The expression, translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   * @param {number} [slot] The local slot index in `frame.locals`, or `-1`
   *   (the default) if no breaker is made.
   * @param {?object} [target] The target which this block's breaking values
   *   carry (see `BreakSignal.newTarget()`), or `null` if none are given.
   * @param {boolean} [isInternal] Whether no program can reach the breaker,
   *   which then takes no number of the vat's (`false` by default).
   */
  constructor(id, expr, span, slot = -1, target = null, isInternal = false) {
    this.#id         = id;
    this.#slot       = slot;
    this.#expr       = expr;
    this.#span       = span;
    this.#target     = target;
    this.#isInternal = isInternal;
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
   * Makes a new breaker (when {@link #slot} is non-negative), with the next
   * `iota` of the frame's vat unless no program can reach it, stores it in
   * `frame.locals`, and evaluates the expression. An escape by this breaker,
   * while the expression is being evaluated, ends that evaluation; anything
   * else thrown, an error or an escape by another breaker, goes on out. A
   * breaking value for this block is taken as what it produces. Once this
   * returns, the breaker is finished.
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {?BaseFabricValue} What the escape or the breaking value gives,
   *   if the breaker's `break` is called; otherwise what the expression
   *   produces (a breaking value for another block included); `null` for
   *   `void`.
   * @throws {FlanRuntimeError} Thrown if the expression fails.
   */
  evaluateElseNull(frame) {
    if (this.#slot < 0) {
      try {
        const value = this.#expr.evaluateElseNull(frame);

        return (this.#target === null) ? value : this.#taken(value);
      } catch (e) {
        throw FlanRuntimeError.withSpan(e, this.#span);
      }
    }

    const iotaFactory = frame.iotaFactory;

    if (iotaFactory === null) {
      throw FlanArgError.mustBe('frame', 'a frame of a vat');
    }

    const breaker = new FabricBreaker(
      (this.#isInternal ? SystemIotas.INTERNAL : iotaFactory).makeIota(),
      this.#id.name);

    frame.locals[this.#slot] = breaker;

    try {
      const value = this.#expr.evaluateElseNull(frame);

      return (this.#target === null) ? value : this.#taken(value);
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
   * What a block which gives breaking values produces, given what its
   * expression produced: the value of a breaking value for this block;
   * otherwise the value itself.
   *
   * @param {?BaseFabricValue} value What the expression produced.
   * @returns {?BaseFabricValue} What the block produces.
   */
  #taken(value) {
    if ((value instanceof BreakSignal)
        && (/** @type {BreakSignal} */ (value).target === this.#target)) {
      return /** @type {BreakSignal} */ (value).value;
    }

    return value;
  }

  static {
    Object.freeze(this);
  }
}
