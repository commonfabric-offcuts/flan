import { FabricFunction, FabricIota } from '@this/data-model';

import { Environment } from '#x/Environment';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/**
 * @typedef {{ name: string, arity: number, bodyFor: (vat: Vat) =>
 * ((...args: Array<BaseFabricValue>) => BaseFabricValue) }} TypeBuiltIn A
 * built-in function: its name, its arity, and a function that makes its body
 * for a vat.
 */

/**
 * A vat, per the manual's runtime chapter: the place where identity-bearing
 * objects are made, with one thread of control. It holds the count of the
 * objects made in it by evaluation, which is where each one's sequence number
 * comes from, and it makes the standard global environment, in which the
 * built-in functions are bound. Expressions that are to share identities are
 * evaluated in environments made from one vat's
 * {@link Vat#globalEnvironment}; an object of one vat means nothing in
 * another.
 *
 * A sequence number is an `int` of any size: the objects made by evaluation
 * count up from `0`, and the built-in functions, which each vat makes for
 * itself as it is constructed, count down from `-1` in the order of
 * {@link Vat.BUILT_IN_NAMES}, so that a built-in function has the same number
 * in every vat, and adding one changes no other number.
 */
export class Vat {
  /** @type {bigint} The sequence number of the next object made here. */
  #nextSequence = 0n;

  /** @type {Environment} The standard global environment. */
  #globalEnvironment;

  /**
   * Constructs an instance, with nothing yet made in it but its built-in
   * functions.
   */
  constructor() {
    let env      = Environment.EMPTY;
    let sequence = -1n;

    for (const { name, arity, bodyFor } of Vat.#BUILT_INS) {
      const iota = new FabricIota(sequence);

      env = env.with(
        name, new FabricFunction(name, iota, arity, bodyFor(this)));
      sequence--;
    }

    this.#globalEnvironment = env;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {Environment} The standard global environment: the bindings of
   * this vat's built-in functions, each under its name.
   */
  get globalEnvironment() {
    return this.#globalEnvironment;
  }

  /**
   * Makes an `iota`, with the next sequence number of this vat. This is what
   * a call of the built-in function `iota` does.
   *
   * @returns {FabricIota} The `iota`.
   */
  makeIota() {
    const result = new FabricIota(this.#nextSequence);

    this.#nextSequence++;

    return result;
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<TypeBuiltIn>} The built-in functions, in the order
   * of their sequence numbers, `-1` first. A new one goes at the end: the
   * order of those before it never changes.
   */
  static #BUILT_INS = Object.freeze([
    Object.freeze({
      name:    'iota',
      arity:   0,
      bodyFor: (/** @type {Vat} */ vat) => () => vat.makeIota()
    })
  ]);

  /**
   * @type {ReadonlyArray<string>} The names of the built-in functions, which
   * are the names the standard global environment binds, in the order of
   * their sequence numbers, `-1` first.
   */
  static BUILT_IN_NAMES = Object.freeze(Vat.#BUILT_INS.map(({ name }) => name));

  static {
    Object.freeze(this);
  }
}
