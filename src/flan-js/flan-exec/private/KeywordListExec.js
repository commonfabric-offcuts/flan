import { FlanRuntimeError } from '@this/error';
import { StringUtil } from '@this/util';

import { MethodCaller } from '#p/MethodCaller';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */

/**
 * @typedef {{ key: string, exec: ExpressionExec, opt: boolean,
 *   method: ?string, span: ?FlanSpan }} KeywordPiece
 * One keyword argument of a {@link KeywordListExec}: its keyword; its value's
 * expression, translated; whether it is optional (omitted when it produces
 * `void`); for a plain one, the name of the method whose argument it is,
 * which the error for `void` words its use by (as that error is made); and
 * the span an error from it is to carry if it has none (that of the node
 * which held it as written).
 */

/**
 * The keyword arguments of a call given as one record (see `ApplyExec`)
 * whose expression is a record
 * built of plain and optional keyword arguments only (`f(k: a, j: ?b)`, as
 * the parser desugars it: a literal record, a call of `intrinsics.record`,
 * or for an optional keyword, a call of `with` whose arguments are the
 * keyword and a block which binds the value and makes an array of it or of
 * none; or a call of `overlay` with several of them), made into a list of
 * keyword arguments to evaluate directly. Evaluating it gives what evaluating
 * that expression would, as a map from each keyword to its value, in the
 * order of the record's keys: each value evaluated once, left to right, an
 * optional one omitted where it produces `void`, and a plain one which
 * produces `void` the same error, at the same place; but it makes no records
 * or arrays and binds no names along the way. `Translator` makes one where it
 * recognizes that shape (see `ApplyExec`).
 */
export class KeywordListExec {
  /** @type {ReadonlyArray<KeywordPiece>} The keyword arguments, in order. */
  #pieces;

  /** @type {?FlanSpan} The span of the keywords' expression. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {Array<KeywordPiece>} pieces The keyword arguments, in the order
   *   written.
   * @param {?FlanSpan} span The span of the keywords' expression as written,
   *   with any path it inherits filled in, or `null` if it has none.
   */
  constructor(pieces, span) {
    this.#pieces = Object.freeze(pieces.map((p) => Object.freeze({ ...p })));
    this.#span   = span;
    Object.freeze(this);
  }

  /**
   * @returns {?FlanSpan} The span of the keywords' expression.
   */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates the keyword arguments, left to right.
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {Map<string, BaseFabricValue>} Each keyword with its value, but
   *   for the optional ones which produced `void`, in the order of a
   *   record's keys (as the record the expression makes gives them, so that
   *   what is checked first, the keyword an error names, is the same).
   * @throws {FlanRuntimeError} Thrown if a value fails, or a plain one
   *   produces `void`.
   */
  mapOf(frame) {
    const pieces = this.#pieces;
    /** @type {Array<[string, BaseFabricValue]>} */
    const entries = [];
    let   sorted  = true;
    let   i       = 0;

    try {
      for (; i < pieces.length; i++) {
        const piece = pieces[i];
        const value = piece.exec.evaluateElseNull(frame);

        if (value !== null) {
          if (sorted && (entries.length !== 0)
              && (StringUtil.compareStrings(
                entries[entries.length - 1][0], piece.key) > 0)) {
            sorted = false;
          }

          entries.push([piece.key, value]);
        } else if (!piece.opt) {
          throw FlanRuntimeError.withSpan(
            FlanRuntimeError.voidFor(MethodCaller.argUseOf(
              /** @type {string} */ (piece.method))),
            piece.exec.span);
        }
      }
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, pieces[i].span ?? this.#span);
    }

    if (!sorted) {
      entries.sort((a, b) => StringUtil.compareStrings(a[0], b[0]));
    }

    return new Map(entries);
  }

  static {
    Object.freeze(this);
  }
}
