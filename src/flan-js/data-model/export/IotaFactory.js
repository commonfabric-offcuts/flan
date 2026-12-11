import { FlanInternalError } from '@this/error';

import { FabricIota } from '#x/FabricIota';

/**
 * The maker of a vat's `iota`s, per the manual's runtime chapter. A vat has
 * one, which is what keeps the numbers of its `iota`s apart: two factories
 * in one vat would hand out the same numbers. It hands out two sequences:
 *
 * * The `iota`s a program makes ({@link #makeIota}): the first has the
 *   sequence number `0`, and each after it the next number up.
 * * The `iota`s of the values the implementation makes for a program, which
 *   the program did not write ({@link #makeSystemIota}), such as the
 *   functions of a top-level program's state machine: from {@link
 *   IotaFactory.SYSTEM_FIRST} down, so that they take none of the program's
 *   numbers.
 *
 * The built-in objects' `iota`s are not made here; they have fixed negative
 * numbers, all greater than {@link IotaFactory.SYSTEM_FIRST}, each its own,
 * which {@link IotaFactory.builtIn} makes and checks, so that they conflict
 * with neither sequence.
 */
export class IotaFactory {
  /** @type {bigint} The sequence number of the next `iota` a program makes. */
  #nextSequence = 0n;

  /** @type {bigint} How many system-made `iota`s have been made here. */
  #systemCount = 0n;

  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * Makes an `iota`, with the next sequence number of the program's.
   *
   * @param {?string} [name] Its name, or `null` (the default) for none.
   * @returns {FabricIota} The `iota`.
   */
  makeIota(name = null) {
    const result = new FabricIota(this.#nextSequence, name);

    this.#nextSequence++;

    return result;
  }

  /**
   * Makes an `iota` of a value the implementation makes for a program, with
   * the next number of the system-made sequence, down from {@link
   * IotaFactory.SYSTEM_FIRST}. It is the vat's own, as every `iota` this
   * makes is, and no other `iota` of the vat has its number.
   *
   * @param {?string} [name] Its name, or `null` (the default) for none.
   * @returns {FabricIota} The `iota`.
   */
  makeSystemIota(name = null) {
    const result =
      new FabricIota(IotaFactory.SYSTEM_FIRST - this.#systemCount, name);

    this.#systemCount++;

    return result;
  }

  //
  // Static members
  //

  /**
   * @type {bigint} The first number of the system-made sequence (see {@link
   * #makeSystemIota}), which counts down from here: far below every built-in
   * object's number, which counts down from `-1` one at a time as built-in
   * objects are added, so that neither range can reach the other. Which
   * number this is, is no part of the language.
   */
  static SYSTEM_FIRST = -(2n ** 32n);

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
   * keep a vat's `iota`s apart: the number is negative and greater than
   * {@link IotaFactory.SYSTEM_FIRST}, so that no `iota` of either of a
   * vat's sequences has it; and no two built-in objects have it, which is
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
    if ((typeof sequence !== 'bigint') || (sequence >= 0n)
        || (sequence <= IotaFactory.SYSTEM_FIRST)) {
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
