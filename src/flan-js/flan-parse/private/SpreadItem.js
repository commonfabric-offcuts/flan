/**
 * @typedef {import('@this/data-model').BaseFabricValue} FlanExpression An
 * expression node (any value, as far as this class is concerned).
 */
/** @typedef {import('#p/SourceText').TextSpan} TextSpan */

/**
 * A spread as the parser reads it, `...` and an expression, among an array
 * literal's elements, a record literal's entries, or a call's arguments. It
 * is not a node: the literal or the call it is in desugars it (to an
 * argument of a `concat` or `overlay` call, or to the arguments of a message
 * made at run time). Not a value either, so that `@this/fval-syntax`'s
 * `BaseValueParser` does not take it for one.
 */
export class SpreadItem {
  /** @type {FlanExpression} The expression. */
  #expression;

  /** @type {?FlanExpression} The operand as written, or `null` for none. */
  #operand;

  /** @type {?TextSpan} The span, from the `...`, or `null` for none. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {FlanExpression} expression The expression.
   * @param {?TextSpan} span The span, from the `...`, or `null` for none.
   * @param {?FlanExpression} [operand] The operand as written, which
   *   `expression` converts, or `null` if the program writes no spread.
   */
  constructor(expression, span, operand = null) {
    this.#expression = expression;
    this.#operand    = operand;
    this.#span       = span;
    Object.freeze(this);
  }

  /** @returns {FlanExpression} The expression. */
  get expression() {
    return this.#expression;
  }

  /** @returns {?FlanExpression} The operand as written, or `null` for none. */
  get operand() {
    return this.#operand;
  }

  /** @returns {?TextSpan} The span, from the `...`, or `null` for none. */
  get span() {
    return this.#span;
  }

  static {
    Object.freeze(this);
  }
}
