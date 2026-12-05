/**
 * @typedef {import('@this/data-model').BaseFabricValue} FlanExpression An
 * expression node (any value, as far as this class is concerned).
 */
/** @typedef {import('#p/OptItem').OptItem} OptItem */

/**
 * A keyword argument as the parser reads it, among a call's arguments:
 * `<name>: <expression>`, `<name>: ?<operand>`, or one of the shorthands
 * `:<name>` and `:?<name>` (for `<name>: <name>` and `<name>: ?<name>`); or a
 * keyword spread, `...: <expression>`, which has no keyword of its own and
 * gives the entries of the record its expression produces. It
 * is not a node: the call it is in desugars its keyword arguments to the
 * keyword arguments' expression of an `Apply`, a record whose entries they
 * are. Not a value either, so that `@this/fval-syntax`'s `BaseValueParser`
 * does not take it for one.
 */
export class KeywordItem {
  /** @type {?string} The keyword, or `null` for a keyword spread. */
  #key;

  /**
   * @type {FlanExpression|OptItem} The value's expression, or, for an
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
   * @param {?string} key The keyword, or `null` for a keyword spread.
   * @param {FlanExpression|OptItem} value The value's expression, or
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

  /** @returns {?string} The keyword, or `null` for a keyword spread. */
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
   * @returns {FlanExpression|OptItem} The value's expression, or an
   * optional item.
   */
  get value() {
    return this.#value;
  }

  static {
    Object.freeze(this);
  }
}
