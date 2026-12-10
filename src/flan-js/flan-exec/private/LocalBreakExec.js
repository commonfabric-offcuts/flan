import { FlanRuntimeError } from '@this/error';

import { BreakSignal } from '#p/BreakSignal';
import { Frames } from '#p/Frames';
import { MethodCaller } from '#p/MethodCaller';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * @type {{ top: *, callSite: * }} The state of the chain of activations (see
 * `Frames`), whose call site a call records, as `CallExec` does.
 */
const FRAMES = Frames.state;

/**
 * The executable form of a call of a block's breaker which ends the block
 * without an escape, `return v` or `break k => v` (or `break`, `continue`):
 * what evaluating one does, which is what the call does as written, except
 * that where the call would end the block by an escape giving its argument's
 * value, this gives that value as a value. In tail position in the block
 * (see `TailBreaks` in `@this/flan-ast`) it is the value itself, as the
 * block's result; on a path the block's breaking values can take (see
 * `BreakPaths`), it is a breaking value for the block (`BreakSignal`). So it
 * evaluates the argument, if any, and it is the same error as the call's if
 * that fails or produces `void`; the value is `void` for a call with no
 * argument. One of the internal objects that `Translator` makes from a parsed
 * expression.
 */
export class LocalBreakExec {
  /** @type {?ExpressionExec} The argument, or `null` for none. */
  #arg;

  /** @type {?FlanSpan} The span of the call, to report errors with. */
  #span;

  /**
   * @type {?object} The target of the block's breaking values, or `null` if
   * the call is in tail position.
   */
  #target;

  /**
   * Constructs an instance.
   *
   * @param {?ExpressionExec} arg The argument, translated, or `null` for
   *   none.
   * @param {?FlanSpan} span The span to report errors with: the call's own,
   *   with any path it inherits filled in, or `null` if it has none.
   * @param {?object} [target] The target of the block's breaking values (see
   *   `BreakSignal.newTarget()`), or `null` if the call is in tail position.
   */
  constructor(arg, span, target = null) {
    this.#arg    = arg;
    this.#span   = span;
    this.#target = target;
    Object.freeze(this);
  }

  /**
   * @returns {?FlanSpan} The span an error about this call carries, or `null`
   * if it has none.
   */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates this call: its argument, if any, as the call evaluates it.
   *
   * @param {Environment} env The environment.
   * @returns {?BaseFabricValue} The argument's value, or `null` for `void`
   *   when there is no argument; for a call not in tail position, a breaking
   *   value holding that.
   * @throws {FlanRuntimeError} Thrown if the argument fails or produces
   *   `void`.
   */
  evaluateElseNull(env) {
    const arg = this.#arg;

    if (arg === null) {
      FRAMES.callSite = this.#span;
      return this.#given(null);
    }

    try {
      const value = arg.evaluateElseNull(env);

      if (value === null) {
        throw FlanRuntimeError.withSpan(
          FlanRuntimeError.voidFor(MethodCaller.argUseOf('break')),
          arg.span);
      }

      FRAMES.callSite = this.#span;
      return this.#given(value);
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }
  }

  /**
   * What this call gives for a value: the value itself in tail position;
   * otherwise a breaking value for the block, holding it.
   *
   * @param {?BaseFabricValue} value The value, or `null` for `void`.
   * @returns {?BaseFabricValue} What the call gives.
   */
  #given(value) {
    const target = this.#target;

    return (target === null)
      ? value
      : /** @type {*} */ (new BreakSignal(target, value));
  }

  static {
    Object.freeze(this);
  }
}
