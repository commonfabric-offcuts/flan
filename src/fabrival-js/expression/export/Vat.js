import {
  BaseFabricValue, FabricBoolean, FabricFunction, FabricIota, FabricSymbol
} from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';
import { FabricStream } from '@this/std-core';

import { Environment } from '#x/Environment';

/**
 * @typedef {{ printStr: (text: string, style:
 * ?import('@this/std-print').PrintTextStyle) => void, printValue: (value:
 * BaseFabricValue, format: import('@this/std-print').PrintFormat) => void
 * }} StreamPort Where a stream's output goes: see `FabricStream`.
 */
/**
 * @typedef {{ stdout: ?StreamPort, stderr: ?StreamPort }} TypePorts The
 * ports of a vat's streams, by name.
 */
/**
 * @typedef {{ name: string, make: (vat: Vat, iota: FabricIota, ports:
 * TypePorts) => BaseFabricValue }} TypeBuiltIn A built-in object: its name,
 * which is the name of its `iota` and the name it is bound under, and a
 * function that makes it for a vat, with the `iota` which is its own.
 */

/**
 * A vat, per the manual's runtime chapter: the place where identity-bearing
 * objects are made, with one thread of control. It holds the count of the
 * objects made in it by evaluation, which is where each one's sequence number
 * comes from, and it makes the standard global environment, in which the
 * built-in objects are bound: the function `iota`, the streams `stdout`
 * and `stderr`, the equality functions `op :==:`, `op :!=:`, `op ==`, and
 * `op !=`, and the ordering functions `op :<:`, `op :<=:`, `op :>:`,
 * `op :>=:`, `op :<=>:`, `op <`, `op <=`, `op >`, `op >=`, and `op <=>`.
 * Expressions that are to share identities are evaluated in
 * environments made from one vat's {@link Vat#globalEnvironment}; an object
 * of one vat means nothing in another.
 *
 * A sequence number is an `int` of any size: the objects made by evaluation
 * count up from `0`, and the built-in objects, which each vat makes for
 * itself as it is constructed, count down from `-1` in the order of
 * {@link Vat.BUILT_IN_NAMES}, so that a built-in object has the same number
 * in every vat, and adding one changes no other number.
 */
export class Vat {
  /** @type {bigint} The sequence number of the next object made here. */
  #nextSequence = 0n;

  /** @type {Environment} The standard global environment. */
  #globalEnvironment;

  /**
   * Constructs an instance, with nothing yet made in it but its built-in
   * objects.
   *
   * @param {object} [options] Options: `stdout` and `stderr`, each the port
   *   of the stream of that name, which is where what a program prints to
   *   the stream goes (see `FabricStream`), or `null` (the default) if the
   *   context has no such stream. The stream is bound either way, and with
   *   no port, printing to it is a runtime error.
   */
  constructor(options = {}) {
    if ((options === null) || (typeof options !== 'object')) {
      throw FabrivalArgumentError.mustBe('options', 'object');
    }

    const { stdout = null, stderr = null, ...rest } = options;
    const unknown = Object.keys(rest);

    if (unknown.length !== 0) {
      throw FabrivalArgumentError.unknownOption('options', unknown[0]);
    }

    const ports = Object.freeze({ stdout, stderr });
    let   env      = Environment.EMPTY;
    let   sequence = -1n;

    for (const { name, make } of Vat.#BUILT_INS) {
      env = env.with(
        name, make(this, new FabricIota(sequence, name), ports));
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
   * this vat's built-in objects, each under its name.
   */
  get globalEnvironment() {
    return this.#globalEnvironment;
  }

  /**
   * Makes an `iota`, with the next sequence number of this vat and no name.
   * This is what a call of the built-in function `iota` does.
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
   * @type {ReadonlyArray<TypeBuiltIn>} The built-in objects, in the order of
   * their sequence numbers, `-1` first. A new one goes at the end: the order
   * of those before it never changes.
   */
  static #BUILT_INS = Object.freeze([
    Object.freeze({
      name: 'iota',
      make: (/** @type {Vat} */ vat, /** @type {FabricIota} */ iota) => {
        return new FabricFunction(iota, 0, () => vat.makeIota());
      }
    }),
    Object.freeze({
      name: 'stdout',
      make: (/** @type {Vat} */ vat_unused, /** @type {FabricIota} */ iota,
          /** @type {TypePorts} */ ports) => {
        return new FabricStream(iota, ports.stdout);
      }
    }),
    Object.freeze({
      name: 'stderr',
      make: (/** @type {Vat} */ vat_unused, /** @type {FabricIota} */ iota,
          /** @type {TypePorts} */ ports) => {
        return new FabricStream(iota, ports.stderr);
      }
    }),
    Object.freeze({
      name: 'op :==:',
      make: (/** @type {Vat} */ vat_unused, /** @type {FabricIota} */ iota) => {
        return new FabricFunction(
          iota, 2, (a, b) => FabricBoolean.from(a.equals(b)));
      }
    }),
    Object.freeze({
      name: 'op :!=:',
      make: (/** @type {Vat} */ vat_unused, /** @type {FabricIota} */ iota) => {
        return new FabricFunction(
          iota, 2, (a, b) => FabricBoolean.from(!a.equals(b)));
      }
    }),
    Object.freeze({
      name: 'op ==',
      make: (/** @type {Vat} */ vat_unused, /** @type {FabricIota} */ iota) => {
        return new FabricFunction(
          iota, 2, (a, b) => FabricBoolean.from(a.equalsIntraType(b)));
      }
    }),
    Object.freeze({
      name: 'op !=',
      make: (/** @type {Vat} */ vat_unused, /** @type {FabricIota} */ iota) => {
        return new FabricFunction(
          iota, 2, (a, b) => FabricBoolean.from(!a.equalsIntraType(b)));
      }
    }),
    Object.freeze({
      name: 'op :<:',
      make: (/** @type {Vat} */ vat_unused, /** @type {FabricIota} */ iota) => {
        return new FabricFunction(
          iota, 2, (a, b) => FabricBoolean.from(a.compare(b) < 0));
      }
    }),
    Object.freeze({
      name: 'op :<=:',
      make: (/** @type {Vat} */ vat_unused, /** @type {FabricIota} */ iota) => {
        return new FabricFunction(
          iota, 2, (a, b) => FabricBoolean.from(a.compare(b) <= 0));
      }
    }),
    Object.freeze({
      name: 'op :>:',
      make: (/** @type {Vat} */ vat_unused, /** @type {FabricIota} */ iota) => {
        return new FabricFunction(
          iota, 2, (a, b) => FabricBoolean.from(a.compare(b) > 0));
      }
    }),
    Object.freeze({
      name: 'op :>=:',
      make: (/** @type {Vat} */ vat_unused, /** @type {FabricIota} */ iota) => {
        return new FabricFunction(
          iota, 2, (a, b) => FabricBoolean.from(a.compare(b) >= 0));
      }
    }),
    Object.freeze({
      name: 'op :<=>:',
      make: (/** @type {Vat} */ vat_unused, /** @type {FabricIota} */ iota) => {
        return new FabricFunction(iota, 2, (a, b) => {
          return new FabricSymbol(
            BaseFabricValue.ORDER_NAMES[a.compare(b) + 1]);
        });
      }
    }),
    Object.freeze({
      name: 'op <',
      make: (/** @type {Vat} */ vat_unused, /** @type {FabricIota} */ iota) => {
        return new FabricFunction(
          iota, 2, (a, b) => FabricBoolean.from(a.compareIntraType(b) < 0));
      }
    }),
    Object.freeze({
      name: 'op <=',
      make: (/** @type {Vat} */ vat_unused, /** @type {FabricIota} */ iota) => {
        return new FabricFunction(
          iota, 2, (a, b) => FabricBoolean.from(a.compareIntraType(b) <= 0));
      }
    }),
    Object.freeze({
      name: 'op >',
      make: (/** @type {Vat} */ vat_unused, /** @type {FabricIota} */ iota) => {
        return new FabricFunction(
          iota, 2, (a, b) => FabricBoolean.from(a.compareIntraType(b) > 0));
      }
    }),
    Object.freeze({
      name: 'op >=',
      make: (/** @type {Vat} */ vat_unused, /** @type {FabricIota} */ iota) => {
        return new FabricFunction(
          iota, 2, (a, b) => FabricBoolean.from(a.compareIntraType(b) >= 0));
      }
    }),
    Object.freeze({
      name: 'op <=>',
      make: (/** @type {Vat} */ vat_unused, /** @type {FabricIota} */ iota) => {
        return new FabricFunction(iota, 2, (a, b) => a['_model_op <=>'](b));
      }
    })
  ]);

  /**
   * @type {ReadonlyArray<string>} The names of the built-in objects, which
   * are the names the standard global environment binds, in the order of
   * their sequence numbers, `-1` first.
   */
  static BUILT_IN_NAMES = Object.freeze(Vat.#BUILT_INS.map(({ name }) => name));

  static {
    Object.freeze(this);
  }
}
