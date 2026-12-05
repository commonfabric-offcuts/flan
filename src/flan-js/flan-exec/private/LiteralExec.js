/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * The executable form of a `Literal`: what evaluating a literal does, which
 * is to produce its value, made once when it was parsed. One of the internal
 * objects that `Translator` makes from a parsed program or expression.
 */
export class LiteralExec {
  /** @type {BaseFabricValue} The value. */
  #value;

  /** @type {?FlanSpan} The span to report errors about it with. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {BaseFabricValue} value The value.
   * @param {?FlanSpan} span The span to report errors about the value with
   *   (in the place it stands, such as a method argument of the wrong type):
   *   the node's own, with any path it inherits filled in, or `null` if it
   *   has none.
   */
  constructor(value, span) {
    this.#value = value;
    this.#span  = span;
    Object.freeze(this);
  }

  /**
   * @returns {?FlanSpan} The span an error about this literal's value
   * carries, or `null` if it has none.
   */
  get span() {
    return this.#span;
  }

  /** @returns {BaseFabricValue} The value. */
  get value() {
    return this.#value;
  }

  /**
   * Evaluates the literal: its value, as a literal always produces one.
   *
   * @param {Environment} env_unused The environment.
   * @returns {BaseFabricValue} The value.
   */
  evaluateElseNull(env_unused) {
    return this.#value;
  }

  static {
    Object.freeze(this);
  }
}
