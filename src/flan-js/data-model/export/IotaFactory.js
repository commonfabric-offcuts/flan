import { FlanArgError } from '@this/error';

import { FabricIota } from '#x/FabricIota';

/**
 * The maker of a vat's `iota`s, per the manual's runtime chapter. A vat has
 * one, which is what keeps the numbers of its `iota`s apart: two factories
 * in one vat would hand out the same numbers. It hands out one sequence,
 * from `0` up, in the order the `iota`s are made ({@link #makeIota}): those
 * of the vat's built-in objects, those a program makes, and those of the
 * values the runtime makes in the vat on its own account (a forwarder of an
 * object of another vat, say) alike, so that of two `iota`s of a vat, the
 * one made first has the smaller number.
 *
 * Process-wide shared built-in objects (built-in classes, metaclasses,
 * shared `core:` functions, the data formats, `core:intrinsics`, and shared
 * guards) take
 * negative sequence numbers from `-1` downward via {@link
 * IotaFactory.makeShared}, so they never collide with any vat's `0+`
 * sequence and cross between vats as themselves.
 */
export class IotaFactory {
  /** @type {bigint} The sequence number of the next `iota` made here. */
  #nextSequence = 0n;

  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * Makes an `iota`, with the next sequence number.
   *
   * @param {?string} [name] Its name, or `null` (the default) for none.
   * @returns {FabricIota} The `iota`.
   */
  makeIota(name = null) {
    const result = new FabricIota(this.#nextSequence, name);

    this.#nextSequence++;

    return result;
  }

  //
  // Static members
  //

  /**
   * @type {bigint} The sequence number of the next process-wide shared
   * `iota` made via {@link IotaFactory.makeShared}.
   */
  static #nextSharedSequence = -1n;

  /**
   * Makes an `iota` for a process-wide shared built-in singleton (a built-in
   * class, metaclass, shared `core:` function, data format, `core:intrinsics`,
   * or shared guard), allocating the next negative sequence number from `-1`
   * downward. Negative numbers never collide with any vat's `0+` sequence and
   * identify shared singletons when crossing between vats.
   *
   * Every call must happen at module load (or during host setup, such as
   * deriving a host intrinsics set), never in response to a running program:
   * vats in one process share this counter, so advancing it at runtime would
   * let one vat observe what another did and break vat isolation.
   *
   * @param {string} name The singleton's name.
   * @returns {FabricIota} The `iota`.
   * @throws {FlanArgError} Thrown if `name` is not a string.
   */
  static makeShared(name) {
    if (typeof name !== 'string') {
      throw FlanArgError.mustBe('name', 'string');
    }

    const result = new FabricIota(IotaFactory.#nextSharedSequence, name);

    IotaFactory.#nextSharedSequence--;

    return result;
  }

  static {
    Object.freeze(this);
  }
}
