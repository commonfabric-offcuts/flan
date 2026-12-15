import { FlanRuntimeError } from '@this/error';

import { MethodCaller } from '#p/MethodCaller';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */

/**
 * @typedef {{ exec: ExpressionExec, opt: boolean, method: ?string,
 *   span: ?FlanSpan }} ArgPiece
 * One argument of an {@link ArgListExec}: its expression, translated; whether
 * it is optional (omitted when it produces `void`); for a plain one, the name
 * of the method whose argument it is, which the error for `void` words its
 * use by (as that error is made); and the span an error from it is to carry
 * if it has none (that of the node which held it as written).
 */

/**
 * The arguments of a call given as one array (see `ApplyExec`) whose
 * expression is an array built of plain and optional arguments only
 * (`f(a, ?x)`, as the parser desugars it: an `intrinsics.array` or empty
 * array, then `append` and `concat` calls, with each optional argument a
 * block which binds its operand's value and makes an array of it or of
 * none), made into a list of arguments to
 * evaluate directly. Evaluating it gives what evaluating that expression
 * would, as the arguments: each argument evaluated once, left to right, an
 * optional one omitted where it produces `void`, and a plain one which
 * produces `void` the same error, at the same place; but it makes no arrays
 * and binds no names along the way. `Translator` makes one where it
 * recognizes that shape (see `ApplyExec`).
 */
export class ArgListExec {
  /** @type {ReadonlyArray<ArgPiece>} The arguments, in order. */
  #pieces;

  /** @type {?FlanSpan} The span of the arguments' expression. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {Array<ArgPiece>} pieces The arguments, in order.
   * @param {?FlanSpan} span The span of the arguments' expression as
   *   written, with any path it inherits filled in, or `null` if it has none.
   */
  constructor(pieces, span) {
    this.#pieces = Object.freeze(pieces.map((p) => Object.freeze({ ...p })));
    this.#span   = span;
    Object.freeze(this);
  }

  /**
   * @returns {?FlanSpan} The span of the arguments' expression, which an
   * error about one of the arguments carries (as for an `ApplyExec`'s).
   */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates the arguments, left to right.
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {Array<BaseFabricValue>} Their values, but for the optional ones
   *   which produced `void`.
   * @throws {FlanRuntimeError} Thrown if an argument fails, or a plain one
   *   produces `void`.
   */
  valuesOf(frame) {
    const pieces = this.#pieces;
    const values = [];
    let   i      = 0;

    try {
      for (; i < pieces.length; i++) {
        const piece = pieces[i];
        const value = piece.exec.evaluateElseNull(frame);

        if (value !== null) {
          values.push(value);
        } else if (!piece.opt) {
          throw FlanRuntimeError.withSpan(
            FlanRuntimeError.voidFor(MethodCaller.argUseOf(
              /** @type {string} */ (piece.method))),
            piece.exec.span);
        }
      }
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, pieces[i].span);
    }

    return values;
  }

  static {
    Object.freeze(this);
  }
}
