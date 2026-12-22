import { FabricIota } from '#x/FabricIota';
import { SystemIotas } from '#x/SystemIotas';

/**
 * The maker of a vat's `iota`s, per the manual's runtime chapter. A vat has
 * one, which is what keeps the numbers of its `iota`s apart: two factories
 * in one vat would hand out the same numbers. It hands out one sequence,
 * from `0` up, in the order the `iota`s are made ({@link #makeIota}): those
 * of the vat's intrinsics and its exit breaker, those of its grant, those a
 * program makes, and those of the values the runtime makes in the vat on its
 * own account (a forwarder of an object of another vat, say) alike, so that of
 * two `iota`s of a vat's sequence, the one made first has the smaller number.
 *
 * What is numbered outside a vat's sequence has its `iota` from `SystemIotas`.
 */
export class IotaFactory {
  /** @type {bigint} The sequence number of the next `iota` made here. */
  #nextSequence = 0n;

  /** @type {boolean} Whether the `iota`s made now are internal ones. */
  #isInternal;

  /**
   * Constructs an instance.
   *
   * @param {boolean} [isInternal] Whether it is not a vat's, but the maker of
   *   the `iota`s of what the system's own code makes in one, which are all
   *   internal ones (see `SystemIotas.INTERNAL`); `false` by default.
   */
  constructor(isInternal = false) {
    this.#isInternal = isInternal;
  }

  /** @returns {boolean} Whether the `iota`s made now are internal ones. */
  get isInternal() {
    return this.#isInternal;
  }

  /**
   * Calls a function which makes objects that no program can reach, and runs
   * none of any program's code: an `iota` made here as it does is an internal
   * one, and takes no number of the sequence.
   *
   * @template T
   * @param {() => T} func The function.
   * @returns {T} What it returns.
   */
  internally(func) {
    const was = this.#isInternal;

    this.#isInternal = true;

    try {
      return func();
    } finally {
      this.#isInternal = was;
    }
  }

  /**
   * Makes an `iota`, with the next sequence number.
   *
   * @param {?string} [name] Its name, or `null` (the default) for none.
   * @returns {FabricIota} The `iota`.
   */
  makeIota(name = null) {
    if (this.#isInternal) {
      return SystemIotas.INTERNAL.makeIota(name);
    }

    const result = new FabricIota(this.#nextSequence, name);

    this.#nextSequence++;

    return result;
  }

  static {
    Object.freeze(this);
  }
}
