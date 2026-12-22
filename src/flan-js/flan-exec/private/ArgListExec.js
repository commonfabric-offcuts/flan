import { FabricArray } from '@this/data-model';
import { FlanRuntimeError } from '@this/error';

import { MethodCaller } from '#p/MethodCaller';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */

/**
 * @typedef {{ exec: ExpressionExec, kind: 'one'|'opt'|'spread',
 *   method: ?string, span: ?FlanSpan, step: ?FlanSpan }} ArgPiece
 * One piece of an {@link ArgListExec}: its expression, translated; what it
 * gives the arguments, its kind: `one` value (a plain argument, or an element
 * of a literal), an `opt`ional argument's value (none where it produces
 * `void`), or a `spread`'s array (a spread's conversion, or a literal with
 * holes), whose elements and holes it gives; for a plain argument, the name of
 * the method whose argument it is, which the error for `void` words its use by
 * (as that error is made); the span an error from it is to carry if it has
 * none (that of the node which held it as written); and, for the last piece
 * of a call of `append` or `concat`, the span of that call, where the
 * arguments so far are checked against the length an array may have, else
 * `null`.
 */

/**
 * The arguments of a call given as one array (see `ApplyExec`) whose
 * expression is an array built of plain arguments, optional ones, and spreads
 * (`f(a, ?x, ...ys)`, as the parser desugars it: an `intrinsics.array`, a
 * literal array, or an empty one, then `append` and `concat` calls, with each
 * optional argument a block which binds its operand's value and makes an array
 * of it or of none, and each spread its conversion to an array), made into a
 * list of pieces to evaluate directly. Evaluating it gives what evaluating
 * that expression would, as the arguments: each piece evaluated once, left to
 * right, an optional argument omitted where it produces `void`, a plain one
 * which produces `void` the same error, at the same place, and arguments
 * longer than an array may be the same error, at the call of `append` or
 * `concat` which would make them; but it makes no arrays and binds no names
 * along the way. Arguments with a hole are left to the caller to report (see
 * {@link #valuesOf}). It also says which piece gave an argument, so that an
 * error about the argument is located there ({@link #spanOfArg}).
 * `Translator` makes one where it recognizes that shape (see `ApplyExec`).
 */
export class ArgListExec {
  /** @type {ReadonlyArray<ArgPiece>} The pieces, in order. */
  #pieces;

  /** @type {?FlanSpan} The span of the arguments' expression. */
  #span;

  /**
   * @type {number} The index of the one piece which can give other than one
   * value, if there is just one; `-1` if there is none; or `-2` if there are
   * several, so that which piece gave an argument is known only from the ends
   * of the pieces' values, recorded as they are evaluated.
   */
  #variableAt;

  /**
   * Constructs an instance.
   *
   * @param {Array<ArgPiece>} pieces The pieces, in order.
   * @param {?FlanSpan} span The span of the arguments' expression as
   *   written, with any path it inherits filled in, or `null` if it has none.
   */
  constructor(pieces, span) {
    const variable = [];

    for (let i = 0; i < pieces.length; i++) {
      if (pieces[i].kind !== 'one') {
        variable.push(i);
      }
    }

    this.#pieces     =
      Object.freeze(pieces.map((p) => Object.freeze({ ...p })));
    this.#span       = span;
    this.#variableAt = (variable.length > 1) ? -2 : (variable[0] ?? -1);
    Object.freeze(this);
  }

  /**
   * @returns {?FlanSpan} The span of the arguments' expression, which an
   * error about the arguments together carries (as for an `ApplyExec`'s).
   */
  get span() {
    return this.#span;
  }

  /**
   * @returns {boolean} Whether {@link #spanOfArg} needs the ends of the
   * pieces' values, which {@link #valuesOf} records into an array it is
   * given: whether more than one piece can give other than one value.
   */
  get tracksEnds() {
    return this.#variableAt === -2;
  }

  /**
   * Gets the span of the piece which gave an argument, for an error about
   * it: an optional argument's (its `?` included), and otherwise that of the
   * piece's expression, a spread's operand for an element of a spread, or if
   * it has none, the piece's.
   *
   * @param {number} position The argument's position, from `1`.
   * @param {number} count The count of arguments.
   * @param {?Array<number>} ends The ends of the pieces' values, as
   *   {@link #valuesOf} recorded them, if {@link #tracksEnds}, else `null`.
   * @returns {?FlanSpan} The span, or `null` if it has none.
   */
  spanOfArg(position, count, ends) {
    const pieces = this.#pieces;
    const at     = position - 1;
    const v      = this.#variableAt;
    let   which;

    if ((at < 0) || (at >= count)) {
      return this.#span;
    } else if (ends !== null) {
      which = 0;

      while (ends[which] <= at) {
        which++;
      }
    } else if ((v < 0) || (at < v)) {
      // Each piece up to the one which can give other than one value gives
      // one.
      which = at;
    } else {
      // And so does each piece after it, counting from the end.
      const fromEnd = count - at;

      which = (fromEnd < pieces.length - v) ? pieces.length - fromEnd : v;
    }

    const piece = pieces[which];

    return (piece.kind === 'opt')
      ? piece.span
      : (piece.exec.span ?? piece.span);
  }

  /**
   * Evaluates the pieces, left to right. Where the arguments have a hole,
   * every piece is evaluated still, but the result is the index of the first
   * hole: the error is the caller's to report, after what it evaluates
   * once the arguments' expression is evaluated, as for that expression's
   * value.
   *
   * @param {ExecFrame} frame The activation frame.
   * @param {?Array<number>} ends Where to record, for each piece, the count
   *   of arguments up to its end, or `null` not to record them.
   * @returns {Array<BaseFabricValue>|number} The arguments, or the index of
   *   their first hole.
   * @throws {FlanRuntimeError} Thrown if a piece fails, a plain argument
   *   produces `void`, or the arguments would be longer than an array may
   *   be.
   */
  valuesOf(frame, ends) {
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

        if ((piece.step !== null) && (length > FabricArray.MAX_LENGTH)) {
          throw FlanRuntimeError.withSpan(
            FlanRuntimeError.arrayTooLong(FabricArray.MAX_LENGTH), piece.step);
        }

        ends?.push(values.length);
      }
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, pieces[i].span);
    }

    return (hole === -1) ? values : hole;
  }

  static {
    Object.freeze(this);
  }
}
