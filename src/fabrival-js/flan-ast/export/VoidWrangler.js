import { FabrivalArgumentError } from '@this/error';

/** @typedef {import('#x/Expression').Expression} Expression */

/**
 * A `void` wrangler, per the manual's Flan page: two or more expressions with
 * a `??` between each and the next, `a ?? b ?? c`. It produces what the first
 * of them to produce a value produces, evaluating them left to right and none
 * after that one; if none produces a value, it produces none. The expressions
 * after the first are the **alternatives**. It holds the expressions, and the
 * source text of each alternative, for errors. Make one with
 * {@link VoidWrangler.of}.
 *
 * `a ?? b ?? c` means `a ?? (b ?? c)`, and an instance holds the three
 * expressions side by side: the first to produce a value is the same either
 * way, and an error in `c` is reported as in one alternative, not in two.
 */
export class VoidWrangler {
  /** @type {ReadonlyArray<Expression>} The expressions, two or more. */
  #operands;

  /**
   * @type {ReadonlyArray<string>} The source text of each alternative: of
   * each of {@link #operands} but the first, in order.
   */
  #texts;

  /**
   * Constructs an instance. Use {@link VoidWrangler.of} rather than calling
   * this directly.
   *
   * @param {Array<Expression>} operands The expressions, two or more.
   * @param {Array<string>} texts The source text of each alternative: of
   *   each of `operands` but the first, in order.
   */
  constructor(operands, texts) {
    // Not `instanceof`, which would make an import cycle.
    if (!Array.isArray(operands) || (operands.length < 2)
        || !operands.every((o) => o?.kind === 'expression')) {
      throw FabrivalArgumentError.mustBe(
        'operands', 'Array<Expression> of two or more');
    } else if (!Array.isArray(texts) || (texts.length !== (operands.length - 1))
        || !texts.every((t) => typeof t === 'string')) {
      throw FabrivalArgumentError.mustBe(
        'texts', 'Array<string>, one for each operand but the first');
    }

    this.#operands = Object.freeze([...operands]);
    this.#texts    = Object.freeze([...texts]);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {'voidWrangler'} The kind of node this is. */
  get kind() {
    return 'voidWrangler';
  }

  /** @returns {ReadonlyArray<Expression>} The expressions, two or more. */
  get operands() {
    return this.#operands;
  }

  /**
   * @returns {ReadonlyArray<string>} The source text of each alternative, in
   * order.
   */
  get texts() {
    return this.#texts;
  }

  //
  // Static members
  //

  /** @type {string} The operator, written between the expressions. */
  static OPERATOR = '??';

  /**
   * Makes an instance.
   *
   * @param {Array<Expression>} operands The expressions, two or more.
   * @param {Array<string>} texts The source text of each alternative: of
   *   each of `operands` but the first, in order.
   * @returns {VoidWrangler} The instance.
   */
  static of(operands, texts) {
    return new VoidWrangler(operands, texts);
  }

  static {
    Object.freeze(this);
  }
}
