import { FlanRuntimeError } from '@this/error';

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
 * The executable form of a call of a block's breaker in tail position in
 * the block (see `TailBreaks` in `@this/flan-ast`), `return v` or `break k
 * => v`: what evaluating one does, which is what the call does as written,
 * except that it produces its argument's value, as the block's result,
 * where the call would end the block by an escape giving that value. So it
 * evaluates the argument, if any, and it is the same error as the call's if
 * that fails or produces `void`; it produces `void` for a call with no
 * argument. One of the internal objects that `Translator` makes from a
 * parsed expression.
 */
export class TailBreakExec {
  /** @type {?ExpressionExec} The argument, or `null` for none. */
  #arg;

  /** @type {?FlanSpan} The span of the call, to report errors with. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {?ExpressionExec} arg The argument, translated, or `null` for
   *   none.
   * @param {?FlanSpan} span The span to report errors with: the call's own,
   *   with any path it inherits filled in, or `null` if it has none.
   */
  constructor(arg, span) {
    this.#arg  = arg;
    this.#span = span;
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
   *   when there is no argument.
   * @throws {FlanRuntimeError} Thrown if the argument fails or produces
   *   `void`.
   */
  evaluateElseNull(env) {
    const arg = this.#arg;

    if (arg === null) {
      FRAMES.callSite = this.#span;
      return null;
    }

    try {
      const value = arg.evaluateElseNull(env);

      if (value === null) {
        throw FlanRuntimeError.withSpan(
          FlanRuntimeError.voidFor(MethodCaller.argUseOf('break')),
          arg.span);
      }

      FRAMES.callSite = this.#span;
      return value;
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }
  }

  static {
    Object.freeze(this);
  }
}
