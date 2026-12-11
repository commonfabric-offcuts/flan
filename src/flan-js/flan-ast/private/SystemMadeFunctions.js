/** @typedef {import('#x/Function').Function} FlanFunction */

/**
 * The record of which `Function` nodes are system-made: those a desugaring
 * makes, which the program did not write, and whose making is no part of
 * what the program does. Each function such a node makes takes a new `iota`
 * from the vat's system-made sequence (`IotaFactory#makeSystemIota()`), not
 * from the program's, so it takes none of the program's sequence numbers;
 * it is noted here with the name that `iota` gets. See `Function`'s
 * `systemMade`.
 */
export class SystemMadeFunctions {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {WeakMap<FlanFunction, ?string>} The functions noted, each with
   * the name of the `iota`s it makes, or `null` for none.
   */
  static #NAMES = new WeakMap();

  /**
   * Indicates whether a function is noted as system-made.
   *
   * @param {FlanFunction} node The function.
   * @returns {boolean} Whether it is.
   */
  static has(node) {
    return SystemMadeFunctions.#NAMES.has(node);
  }

  /**
   * Gets the name of the `iota`s a system-made function makes.
   *
   * @param {FlanFunction} node The function.
   * @returns {?string} The name, or `null` for none (or if it is not noted).
   */
  static iotaNameElseNull(node) {
    return SystemMadeFunctions.#NAMES.get(node) ?? null;
  }

  /**
   * Notes that a function is system-made.
   *
   * @param {FlanFunction} node The function.
   * @param {?string} iotaName The name of the `iota`s it makes, or `null`
   *   for none.
   */
  static note(node, iotaName) {
    SystemMadeFunctions.#NAMES.set(node, iotaName);
  }

  static {
    Object.freeze(this);
  }
}
