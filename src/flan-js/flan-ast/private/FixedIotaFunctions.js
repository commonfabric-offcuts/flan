/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('#x/Function').Function} FlanFunction */

/**
 * The record of which `Function` nodes make functions with a fixed `iota`,
 * as a built-in function has, rather than one the vat makes each time:
 * those a desugaring makes, which the program did not write, and whose
 * making is no part of what the program does, so takes none of the vat's
 * sequence numbers. See `Function`'s `fixedIota`.
 */
export class FixedIotaFunctions {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {WeakMap<FlanFunction, FabricIota>} The functions noted. */
  static #IOTAS = new WeakMap();

  /**
   * Gets the fixed `iota` noted for a function.
   *
   * @param {FlanFunction} node The function.
   * @returns {?FabricIota} The `iota`, or `null` if none has been noted.
   */
  static iotaElseNull(node) {
    return FixedIotaFunctions.#IOTAS.get(node) ?? null;
  }

  /**
   * Notes that a function's values all have the given `iota`.
   *
   * @param {FlanFunction} node The function.
   * @param {FabricIota} iota The `iota`.
   */
  static note(node, iota) {
    FixedIotaFunctions.#IOTAS.set(node, iota);
  }

  static {
    Object.freeze(this);
  }
}
