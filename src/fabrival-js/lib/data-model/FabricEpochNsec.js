import { BaseTemporal } from '#x/data-model/BaseTemporal';


/**
 * A `FabricValue` of type `epochNsec`: a count of nanoseconds since the POSIX
 * Epoch (1970-01-01T00:00:00Z). See {@link BaseTemporal}.
 */
export class FabricEpochNsec extends BaseTemporal {
  // @defaultConstructor

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'epochNsec';

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
