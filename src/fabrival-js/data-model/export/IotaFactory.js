import { FabricIota } from '#x/FabricIota';

/**
 * The maker of the `iota`s a program makes, per the manual's runtime
 * chapter: the first has the sequence number `0`, and each after it the next
 * number up. A vat has one, which is what keeps the numbers of its `iota`s
 * apart: two factories in one vat would hand out the same numbers. The
 * built-in objects' `iota`s are not made here; they have negative numbers,
 * which never conflict with these.
 */
export class IotaFactory {
  /** @type {bigint} The sequence number of the next `iota` made here. */
  #nextSequence = 0n;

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

  static {
    Object.freeze(this);
  }
}
