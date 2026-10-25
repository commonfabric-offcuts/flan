import { BaseTemporal } from '#x/data-model/BaseTemporal';


/**
 * A `FabricValue` of type `epochDay`: a count of days since the POSIX Epoch
 * (1970-01-01). See {@link BaseTemporal}.
 */
export class FabricEpochDay extends BaseTemporal {
  // @defaultConstructor

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'epochDay';

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
