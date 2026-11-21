import { FabrivalArgumentError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';

/**
 * A `FabricValue` of type `null`. There is exactly one instance,
 * {@link FabricNull.INSTANCE}.
 */
export class FabricNull extends BaseFabricValue {
  /**
   * Constructs the one instance. Throws if called again.
   */
  constructor() {
    super();

    if (FabricNull.INSTANCE !== undefined) {
      throw FabrivalArgumentError.limitedInstances('FabricNull', 'FabricNull.INSTANCE', 1);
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
  static TYPE_NAME = 'null';

  /** @type {FabricNull} The one and only instance. */
  static INSTANCE = new FabricNull();

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
