import { FabricArray } from '@this/data-model';
import { FlanRuntimeError } from '@this/error';

import { CallSite } from '#p/CallSite';
import { MethodCaller } from '#p/MethodCaller';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */
/** @typedef {import('#p/Frames').RawFrame} RawFrame */

/**
 * @typedef {{ exec: ExpressionExec, kind: 'one'|'opt'|'spread',
 *   method: ?string, span: ?FlanSpan }} ArgPiece
 * One piece of an {@link ArgListExec}: its expression, translated; what it
 * gives the arguments, its kind: `one` value (a plain argument, or an element
 * of a literal), an `opt`ional argument's value (none where it produces
 * `void`), or a `spread`'s array (a spread's conversion, or a literal with
 * holes), whose elements and holes it gives; for a plain argument, the name of
 * the method whose argument it is, which the error for `void` words its use by
 * (as that error is made); and the span an error from it is to carry if it
 * has none (that of the node which held it as written).
 */

/**
 * The arguments of a call given as one array (see `ApplyExec`) whose
 * expression is an array built of plain arguments, optional ones, and spreads
 * (`f(a, ?x, ...ys)`, as the parser desugars it: a call of `concat` on the
 * empty array, whose arguments are calls of `intrinsics.array` and literal
 * arrays, for each optional argument a block which binds its operand's value
 * and makes an array which holds it or is empty, and for each spread its
 * conversion to an array; or one of these alone), made into a list of pieces to
 * evaluate directly. Evaluating it gives what evaluating that expression would,
 * as the arguments: each piece evaluated once, left to right, an optional
 * argument omitted where it produces `void`, a plain one which produces `void`
 * the same error, at the same place, and arguments longer than an array may be
 * the same error, at the call of `concat` which would make them; but it makes
 * no arrays and binds no names along the way. Arguments with a hole are left to
 * the caller to report (see {@link #valuesOf}). `Translator` makes one where it
 * recognizes that shape (see `ApplyExec`).
 */
export class ArgListExec {
  /** @type {ReadonlyArray<ArgPiece>} The pieces, in order. */
  #pieces;

  /** @type {?FlanSpan} The span of the arguments' expression. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {Array<ArgPiece>} pieces The pieces, in order.
   * @param {?FlanSpan} span The span of the arguments' expression as
   *   written, with any path it inherits filled in, or `null` if it has none.
   */
  constructor(pieces, span) {
    this.#pieces = Object.freeze(pieces.map((p) => Object.freeze({ ...p })));
    this.#span   = span;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {?FlanSpan} The span of the arguments' expression, which an
   * error about the arguments together carries (as for an `ApplyExec`'s).
   */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates the pieces, left to right. Where the arguments have a hole,
   * every piece is evaluated still, but the result is the index of the first
   * hole: the error is the caller's to report, after what it evaluates
   * once the arguments' expression is evaluated, as for that expression's
   * value.
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {Array<BaseFabricValue>|number} The arguments, or the index of
   *   their first hole.
   * @throws {FlanRuntimeError} Thrown if a piece fails, a plain argument
   *   produces `void`, or the arguments would be longer than an array may
   *   be.
   */
  valuesOf(frame) {
    const pieces = this.#pieces;
    const values = [];
    let   length = 0;
    let   hole   = -1;
    let   i      = 0;

    try {
      for (; i < pieces.length; i++) {
        const piece = pieces[i];
        const value = piece.exec.evaluateElseNull(frame);

        switch (piece.kind) {
          case 'one': {
            if (value === null) {
              throw FlanRuntimeError.withSpan(
                FlanRuntimeError.voidFor(MethodCaller.argUseOf(
                  /** @type {string} */ (piece.method))),
                piece.exec.span);
            }

            values.push(value);
            length++;
            break;
          }

          case 'opt': {
            if (value !== null) {
              values.push(value);
              length++;
            }

            break;
          }

          case 'spread': {
            // An array, as the spread's conversion makes.
            const array = /** @type {FabricArray} */ (value);

            if (hole === -1) {
              const items = array.items();

              while (items.next()) {
                if (items.holeCount !== 0) {
                  hole = length + items.index;
                  break;
                }

                values.push(/** @type {BaseFabricValue} */ (items.element));
              }
            }

            length += array.length;
            break;
          }
        }
      }
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, pieces[i].span ?? this.#span);
    }

    if (length > FabricArray.MAX_LENGTH) {
      throw FlanRuntimeError.withSpan(
        FlanRuntimeError.arrayTooLong(FabricArray.MAX_LENGTH), this.#span,
        ArgListExec.#CONCAT_FRAMES);
    }

    return (hole === -1) ? values : hole;
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<RawFrame>} The frame of the call of `concat` which
   * the arguments stand for.
   */
  static #CONCAT_FRAMES =
    Object.freeze([CallSite.builtInFrame('concat')]);

  static {
    Object.freeze(this);
  }
}
