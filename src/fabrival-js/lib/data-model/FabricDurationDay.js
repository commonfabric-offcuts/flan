import { BaseTemporal } from '#x/data-model/BaseTemporal';


/**
 * A `FabricValue` of type `durationDay`: a count of days, a span of whole days.
 * See {@link BaseTemporal}.
 */
export class FabricDurationDay extends BaseTemporal {
  // @defaultConstructor

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'durationDay';

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
