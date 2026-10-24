/**
 * A `FabricValue` of type `symbol`: a name used as a value. Two symbols with
 * the same string are equal. (Not a JS `Symbol`, which carries its description
 * only awkwardly.)
 */
export class FabricSymbol {
  /** @type {string} The symbol's string. */
  #string;

  /**
   * Constructs an instance.
   *
   * @param {string} string The symbol's string.
   */
  constructor(string) {
    if (typeof string !== 'string') {
      throw new TypeError('Symbol string must be a string.');
    }

    this.#string = string;
    Object.freeze(this);
  }

  /** @returns {string} The symbol's string. */
  get string() {
    return this.#string;
  }

  //
  // Static members
  //

  static {
    Object.freeze(this);
  }
}
