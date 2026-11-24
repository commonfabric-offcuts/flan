/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * The executable form of a `Literal`: what evaluating a literal does, which
 * is to produce its value, made once when it was parsed. One of the internal
 * objects that `Translator` makes from a parsed expression, each of which
 * evaluates its own part of it.
 */
export class LiteralExec {
  /** @type {BaseFabricValue} The value. */
  #value;

  /**
   * Constructs an instance.
   *
   * @param {BaseFabricValue} value The value.
   */
  constructor(value) {
    this.#value = value;
    Object.freeze(this);
  }

  /** @returns {BaseFabricValue} The value. */
  get value() {
    return this.#value;
  }

  /**
   * Evaluates the literal: its value.
   *
   * @param {Environment} env_unused The environment.
   * @returns {BaseFabricValue} The value.
   */
  evaluate(env_unused) {
    return this.#value;
  }

  /**
   * Evaluates the literal, as {@link #evaluate} does: a literal always
   * produces a value.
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
