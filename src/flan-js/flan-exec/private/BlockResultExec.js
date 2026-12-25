import { FlanRuntimeError } from '@this/error';

/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */

/**
 * The executable form of a block whose result must produce a value (one
 * written `=> <expression>`, not `=> ?<operand>`): what evaluating one does,
 * which is to evaluate the block, and fail where its result produces `void`. An
 * escape which leaves the block is not its result, whatever it gives. One of
 * the internal objects that `Translator` makes from a parsed expression.
 */
export class BlockResultExec {
  /** @type {ExpressionExec} The block, translated. */
  #block;

  /**
   * @type {?FlanSpan} The span of the block's result, or the block's if that
   * has none, for the error.
   */
  #span;

  /** @type {string} What the result is for, in the error. */
  #use;

  /**
   * Constructs an instance.
   *
   * @param {ExpressionExec} block The block, translated.
   * @param {?FlanSpan} span The span of the block's result, or the block's if
   *   that has none, with any path it inherits filled in; or `null` if neither
   *   has one.
   * @param {string} use What the result is for, in the error:
   *   {@link #BLOCK_USE} or {@link #FUNCTION_USE}.
   */
  constructor(block, span, use) {
    this.#block = block;
    this.#span  = span;
    this.#use   = use;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {?FlanSpan} The span an error about the result carries, or
   * `null` for none.
   */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates the block, which must produce a value.
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {*} The block's value, or a breaking value it gives.
   * @throws {FlanRuntimeError} Thrown if the block produces `void`.
   */
  evaluateElseNull(frame) {
    const result = this.#block.evaluateElseNull(frame);

    if (result === null) {
      throw FlanRuntimeError.withSpan(
        FlanRuntimeError.voidFor(this.#use), this.#span);
    }

    return result;
  }

  //
  // Static members
  //

  /** @type {string} What a block's result is for. */
  static BLOCK_USE = 'the result of this block';

  /** @type {string} What the result of a function's body is for. */
  static FUNCTION_USE = 'the result of this function';

  static {
    Object.freeze(this);
  }
}
