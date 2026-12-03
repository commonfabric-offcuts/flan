/**
 * @typedef {import('@this/data-model').BaseFabricValue} FlanExpression An
 * expression node (any value, as far as this class is concerned).
 */
/** @typedef {import('#p/OptionalItem').OptionalItem} OptionalItem */

/**
 * A keyword argument as the parser reads it, among a call's arguments:
 * `<name>: <expression>`, `<name>: ?<operand>`, or one of the shorthands
 * `:<name>` and `:?<name>` (for `<name>: <name>` and `<name>: ?<name>`). It
 * is not a node: the call it is in desugars its keyword arguments to the
 * keyword arguments' expression of an `Apply`, a record whose entries they
 * are. Not a value either, so that `@this/fval-syntax`'s `BaseValueParser`
 * does not take it for one.
 */
export class KeywordItem {
  /** @type {string} The keyword. */
  #key;

  /**
   * @type {FlanExpression|OptionalItem} The value's expression, or, for an
   * optional keyword argument, its operand as an optional item.
   */
  #value;

  /**
   * @type {{ keyStart: number, keyEnd: number, valueStart: number,
   *   valueEnd: number }} Where the keyword and the value are written.
   */
  #positions;

  /**
   * Constructs an instance.
   *
   * @param {string} key The keyword.
   * @param {FlanExpression|OptionalItem} value The value's expression, or
   *   an optional item.
   * @param {{ keyStart: number, keyEnd: number, valueStart: number,
   *   valueEnd: number }} positions Where the keyword and the value are
   *   written (also used for errors).
   */
  constructor(key, value, positions) {
    this.#key       = key;
    this.#value     = value;
    this.#positions = Object.freeze({ ...positions });
    Object.freeze(this);
  }

  /** @returns {string} The keyword. */
  get key() {
    return this.#key;
  }

  /**
   * @returns {{ keyStart: number, keyEnd: number, valueStart: number,
   *   valueEnd: number }} Where the keyword and the value are written.
   */
  get positions() {
    return this.#positions;
  }

  /**
   * @returns {FlanExpression|OptionalItem} The value's expression, or an
   * optional item.
   */
  get value() {
    return this.#value;
  }

  static {
    Object.freeze(this);
  }
}
