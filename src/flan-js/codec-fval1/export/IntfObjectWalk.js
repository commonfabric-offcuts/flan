import { FlanInternalError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricRecord} FabricRecord */

/**
 * What a walk of a value has found of the `iota`s and objects in it, which are
 * the values FVAL1 has no form for: what a `Fval1Writer` which writes them has
 * to know of all of them before it writes the first. `@this/codec-debug` has
 * the implementation.
 *
 * @interface
 */
export class IntfObjectWalk {
  /**
   * @returns {ReadonlySet<BaseFabricValue>} The `iota`s and objects which the
   * text comes to more than once, to be written with a label.
   */
  get repeated() {
    throw FlanInternalError.abstractMethod('repeated');
  }

  /**
   * @returns {ReadonlyMap<BaseFabricValue, FabricRecord>} The state of each
   * object which is to be written with one.
   */
  get states() {
    throw FlanInternalError.abstractMethod('states');
  }

  static {
    Object.freeze(this);
  }
}
