import { FabrivalArgumentError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';

/**
 * A `FabricValue` of type `undefined`. There is exactly one instance,
 * {@link FabricUndefined.INSTANCE}. It is a value in its own right: a record
 * property or array element holding it is present (unlike a hole).
 */
export class FabricUndefined extends BaseFabricValue {
  /**
   * Constructs the one instance. Throws if called again.
   */
  constructor() {
    super();

    if (FabricUndefined.INSTANCE !== undefined) {
      throw FabrivalArgumentError.limitedInstances('FabricUndefined', 'FabricUndefined.INSTANCE', 1);
    }
  }

  //
  // Instance members
  //

  /** @override */
  _impl_equals(other_unused) {
    return true;
  }

  /** @override */
  _impl_compare(other_unused) {
    return 0;
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'undefined';

  /** @type {FabricUndefined} The one and only instance. */
  static INSTANCE = new FabricUndefined();

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
