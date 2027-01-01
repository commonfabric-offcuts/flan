/** @typedef {import('#x/Function').Function} FlanFunction */

/**
 * The record of which `Function` nodes do not bind their own name in their
 * expressions, if they have one, as a function expression or statement does:
 * a class's members
 * (its constructors, methods, and helper functions), which a `Class` notes as
 * it is made, and a top-level program's function, which a `Program` notes.
 * See `Function`'s `ownName`.
 */
export class OwnlessFunctions {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {WeakSet<FlanFunction>} The functions noted. */
  static #FUNCTIONS = new WeakSet();

  /**
   * Tells whether a function has been noted as not binding its own name.
   *
   * @param {FlanFunction} node The function.
   * @returns {boolean} Whether it has.
   */
  static has(node) {
    return OwnlessFunctions.#FUNCTIONS.has(node);
  }

  /**
   * Notes that a function does not bind its own name.
   *
   * @param {FlanFunction} node The function.
   */
  static note(node) {
    OwnlessFunctions.#FUNCTIONS.add(node);
  }

  static {
    Object.freeze(this);
  }
}
