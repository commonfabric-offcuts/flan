import { BaseTemporal } from '#x/data-model/BaseTemporal';


/**
 * A `FabricValue` of type `durationNsec`: a count of nanoseconds, a span of
 * time. See {@link BaseTemporal}.
 */
export class FabricDurationNsec extends BaseTemporal {
  // @defaultConstructor

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'durationNsec';

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
