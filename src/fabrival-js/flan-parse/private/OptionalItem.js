/**
 * @typedef {import('@this/data-model').BaseFabricValue} FlanExpression An
 * expression node (any value, as far as this class is concerned).
 */
/** @typedef {import('#p/SourceText').TextSpan} TextSpan */

/**
 * An argument marked as optional, as the parser reads it, `?` and an
 * operand, among a call's arguments: the argument if the operand produces a
 * value, and otherwise no argument at all. It is not a node: the call it is
 * in desugars it, as an argument spread is (see `SpreadItem`), to the
 * spread of an array of the operand's value, or of no elements. Not a value
 * either, so that `@this/fval-syntax`'s `BaseValueParser` does not take it
 * for one.
 */
export class OptionalItem {
  /** @type {FlanExpression} The expression. */
  #expression;

  /** @type {?TextSpan} The span, from the `?`, or `null` for none. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {FlanExpression} expression The expression.
   * @param {?TextSpan} span The span, from the `?`, or `null` for none.
   */
  constructor(expression, span) {
    this.#expression = expression;
    this.#span       = span;
    Object.freeze(this);
  }

  /** @returns {FlanExpression} The expression. */
  get expression() {
    return this.#expression;
  }

  /** @returns {?TextSpan} The span, from the `?`, or `null` for none. */
  get span() {
    return this.#span;
  }

  static {
    Object.freeze(this);
  }
}
