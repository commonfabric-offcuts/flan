import { FlanRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/ApplyExec').ApplyExec} ApplyExec */
/** @typedef {import('#p/MessageExec').MessageExec} MessageExec */
/** @typedef {import('#p/SendExec').SendExec} SendExec */
/** @typedef {import('#p/BlockExec').BlockExec} BlockExec */
/** @typedef {import('#p/BlockResultExec').BlockResultExec} BlockResultExec */
/** @typedef {import('#p/BreakerExec').BreakerExec} BreakerExec */
/** @typedef {import('#p/CallExec').CallExec} CallExec */
/** @typedef {import('#p/ClassStateExec').ClassStateExec} ClassStateExec */
/** @typedef {import('#p/GuardCheckExec').GuardCheckExec} GuardCheckExec */
/** @typedef {import('#p/IfExec').IfExec} IfExec */
/** @typedef {import('#p/IsVoidExec').IsVoidExec} IsVoidExec */
/** @typedef {import('#p/LiteralExec').LiteralExec} LiteralExec */
/** @typedef {import('#p/LoopExec').LoopExec} LoopExec */
/**
 * @typedef {import('#p/SuperConstructExec').SuperConstructExec}
 *   SuperConstructExec
 */
/** @typedef {import('#p/SuperTargetExec').SuperTargetExec} SuperTargetExec */
/** @typedef {import('#p/LocalBreakExec').LocalBreakExec} LocalBreakExec */
/** @typedef {import('#p/FunctionExec').FunctionExec} FunctionExec */
/** @typedef {import('#p/LocatedExec').LocatedExec} LocatedExec */
/** @typedef {import('#p/ThrowExec').ThrowExec} ThrowExec */
/** @typedef {import('#p/TryExec').TryExec} TryExec */
/** @typedef {import('#p/ClassExec').ClassExec} ClassExec */
/** @typedef {import('#p/VarRefExec').VarRefExec} VarRefExec */
/**
 * @typedef {import('#p/VoidWranglerExec').VoidWranglerExec} VoidWranglerExec
 */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */

/**
 * @typedef {{ path?: string, start?: number, length?: number }} FlanSpan A
 * node's span (see the manual's page on Flan AST types).
 */

/**
 * @typedef {LiteralExec|VarRefExec|CallExec|ApplyExec|SendExec|MessageExec
 *   |VoidWranglerExec|BlockExec|IfExec|BreakerExec|LoopExec|FunctionExec
 *   |IsVoidExec|TryExec|ThrowExec|ClassExec|ClassStateExec|SuperTargetExec
 *   |SuperConstructExec|LocalBreakExec|BlockResultExec|LocatedExec
 *   |GuardCheckExec} ExpressionExec
 * An expression node, translated: each has `evaluateElseNull(frame)`, which
 * gives its value or `null` if it produces none, and `span`, the span an
 * error about it carries.
 */

/**
 * Helpers for evaluating translated expressions where a value is required,
 * in the words of the place the expression stands in.
 */
export class Evaluation {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Evaluates an expression where a value is required: one which produces
   * `void` is a runtime error, saying what the value was for, with the
   * expression's span.
   *
   * @param {ExpressionExec} exec The expression, translated.
   * @param {ExecFrame} frame The activation frame.
   * @param {string} use What the value is for, as the error says it, with
   *   its article (`a method argument`, `the receiver of a call`).
   * @returns {BaseFabricValue} The value.
   * @throws {FlanRuntimeError} Thrown if the expression fails or
   *   produces `void`.
   */
  static valueOf(exec, frame, use) {
    const value = exec.evaluateElseNull(frame);

    if (value === null) {
      throw FlanRuntimeError.withSpan(
        FlanRuntimeError.voidFor(use), exec.span);
    }

    return value;
  }

  /**
   * Gets a place's name with its indefinite article.
   *
   * @param {string} name The name (`array element`).
   * @returns {string} The name with `a` or `an` before it.
   */
  static withArticle(name) {
    return /^[aeiou]/.test(name) ? `an ${name}` : `a ${name}`;
  }

  static {
    Object.freeze(this);
  }
}
