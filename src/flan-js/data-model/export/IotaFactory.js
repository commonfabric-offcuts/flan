import { FlanInternalError } from '@this/error';

import { FabricIota } from '#x/FabricIota';

/**
 * The maker of a vat's `iota`s, per the manual's runtime chapter. A vat has
 * one, which is what keeps the numbers of its `iota`s apart: two factories
 * in one vat would hand out the same numbers. It hands out one sequence,
 * from `0` up, in the order the `iota`s are made ({@link #makeIota}): those
 * a program makes, and those of the values the runtime makes in the vat on
 * its own account (a forwarder of an object of another vat, say) alike, so
 * that of two `iota`s of a vat, the one made first has the smaller number.
 *
 * The built-in objects' `iota`s are not made here; they have fixed negative
 * numbers, each its own, which {@link IotaFactory.builtIn} makes and checks,
 * so that they are below every number of the sequence.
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
   * @type {Map<bigint, string>} The built-in objects' sequence numbers made
   * so far (see {@link IotaFactory.builtIn}), each with its object's name.
   */
  static #BUILT_INS = new Map();

  /**
   * @returns {ReadonlyMap<bigint, string>} The built-in objects' sequence
   * numbers made so far, each with its object's name.
   */
  static get builtIns() {
    return new Map(IotaFactory.#BUILT_INS);
  }

  /**
   * Makes the `iota` of a built-in object, with its fixed sequence number.
   * Every built-in object's `iota` is made here, which checks the rules that
   * keep a vat's `iota`s apart: the number is negative, so that no `iota` a
   * vat makes has it; and no two built-in objects have it, which is
   * to say that each time it is made, it is made with the same name (one
   * built-in object may be made more than once, such as a stream for each
   * host that makes one, and is the same built-in object each time).
   *
   * @param {bigint} sequence The number.
   * @param {string} name The object's name.
   * @returns {FabricIota} The `iota`.
   * @throws {FlanInternalError} Thrown if the rules are not kept.
   */
  static builtIn(sequence, name) {
    if ((typeof sequence !== 'bigint') || (sequence >= 0n)) {
      throw FlanInternalError.unexpectedState(
        `not a built-in sequence number: ${sequence}`);
    }

    const already = IotaFactory.#BUILT_INS.get(sequence);

    if (already === undefined) {
      IotaFactory.#BUILT_INS.set(sequence, name);
    } else if (already !== name) {
      throw FlanInternalError.unexpectedState(
        `built-in sequence number ${sequence} of both \`${already}\` `
        + `and \`${name}\``);
    }

    return new FabricIota(sequence, name);
  }

  static {
    Object.freeze(this);
  }
}
