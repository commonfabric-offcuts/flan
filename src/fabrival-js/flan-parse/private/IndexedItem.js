/**
 * @typedef {import('@this/data-model').BaseFabricValue} FlanExpression An
 * expression node (any value, as far as this class is concerned).
 */
/** @typedef {import('#p/OptionalItem').OptionalItem} OptionalItem */
/** @typedef {import('#p/SourceText').TextSpan} TextSpan */
/** @typedef {import('#p/VoidItem').VoidItem} VoidItem */

/**
 * An indexed entry as the parser reads it, `<index>: <value>`, at the end of
 * an array literal's elements: the index (an `int` literal, or an expression
 * written in parentheses) and the value to set there, which is an
 * expression, `void` (a hole there), or an optional value (`?` and an
 * operand). It is not a node: the literal it is in desugars it to an
 * argument of a call of `with` or `without`. Not a value either, so that
 * `@this/fval-syntax`'s `BaseValueParser` does not take it for one.
 */
export class IndexedItem {
  /** @type {FlanExpression} The index's expression. */
  #index;

  /** @type {FlanExpression|OptionalItem|VoidItem} The value. */
  #value;

  /** @type {?TextSpan} The span, from the index, or `null` for none. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {FlanExpression} index The index's expression.
   * @param {FlanExpression|OptionalItem|VoidItem} value The value: an
   *   expression, an optional value, or `void`.
   * @param {?TextSpan} span The span, from the index, or `null` for none.
   */
  constructor(index, value, span) {
    this.#index = index;
    this.#value = value;
    this.#span  = span;
    Object.freeze(this);
  }

  /** @returns {FlanExpression} The index's expression. */
  get index() {
    return this.#index;
  }

  /** @returns {?TextSpan} The span, from the index, or `null` for none. */
  get span() {
    return this.#span;
  }

  /**
   * @returns {FlanExpression|OptionalItem|VoidItem} The value: an
   * expression, an optional value, or `void`.
   */
  get value() {
    return this.#value;
  }

  static {
    Object.freeze(this);
  }
}
