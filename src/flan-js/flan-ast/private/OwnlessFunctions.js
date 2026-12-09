/** @typedef {import('#x/Function').Function} FlanFunction */

/**
 * The record of which `Function` nodes bind no name of their own in their
 * expressions, unlike a function expression or statement: a class's members
 * (its constructors, methods, and helper functions), which a `Class` notes as
 * it is made, and a top-level program's function, which a `Program` notes.
 * See `Function`'s `bindsOwnName`.
 */
export class OwnlessFunctions {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {WeakSet<FlanFunction>} The functions noted. */
  static #FUNCTIONS = new WeakSet();

  /**
   * Tells whether a function has been noted as binding no name of its own.
   *
   * @param {FlanFunction} node The function.
   * @returns {boolean} Whether it has.
   */
  static has(node) {
    return OwnlessFunctions.#FUNCTIONS.has(node);
  }

  /**
   * Notes that a function binds no name of its own.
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
