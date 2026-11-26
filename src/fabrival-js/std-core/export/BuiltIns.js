import { FabricFunction, FabricIota } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { FabricIntrinsics } from '#x/FabricIntrinsics';
import { FabricStream } from '#x/FabricStream';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/** @typedef {import('#x/FabricStream').PrintSink} PrintSink */

/**
 * @typedef {{ stdout: ?PrintSink, stderr: ?PrintSink }} TypeSinks The
 * print sinks of a vat's streams, by name, each `null` if the vat has no such
 * stream.
 */
/**
 * @typedef {{ name: string, make: (iotaFactory: IotaFactory, iota: FabricIota,
 * sinks: TypeSinks) => ?BaseFabricValue }} TypeBuiltIn A built-in object:
 * its name, which is the name of its `iota` and the name it is bound under,
 * and a function that makes it, with the `iota` which is its own, or yields
 * `null` if the vat has none.
 */

/**
 * The built-in objects, per the manual's runtime chapter: the function
 * `iota`, the streams `stdout` and `stderr`, and the intrinsics object
 * (`FabricIntrinsics`), whose methods the comparison operators and instances
 * with expressions in them parse to calls of. Each vat makes its own, as the
 * bindings of its standard global environment ({@link BuiltIns.make}), but
 * for the intrinsics object, which is the one every vat shares.
 *
 * The `iota` of a built-in object has a negative sequence number, `-1` for
 * the first in {@link BuiltIns.NAMES} and one less for each after it,
 * whether or not the vat has the object (a stream it has no print sink for), as
 * the convention among this project's implementations has it (see
 * "Built-in objects' sequence numbers" in
 * `docs/development/implementation-notes.md`).
 */
export class BuiltIns {
  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<TypeBuiltIn>} The built-in objects, in the order of
   * their sequence numbers, `-1` first.
   */
  static #TABLE = Object.freeze([
    Object.freeze({
      name: 'iota',
      make: (/** @type {IotaFactory} */ iotaFactory,
          /** @type {FabricIota} */ iota) => {
        return new FabricFunction(iota, 0, () => iotaFactory.makeIota());
      }
    }),
    Object.freeze({
      name: 'stdout',
      make: (/** @type {IotaFactory} */ iotaFactory_unused,
          /** @type {FabricIota} */ iota, /** @type {TypeSinks} */ sinks) => {
        return (sinks.stdout === null)
          ? null
          : new FabricStream(iota, sinks.stdout);
      }
    }),
    Object.freeze({
      name: 'stderr',
      make: (/** @type {IotaFactory} */ iotaFactory_unused,
          /** @type {FabricIota} */ iota, /** @type {TypeSinks} */ sinks) => {
        return (sinks.stderr === null)
          ? null
          : new FabricStream(iota, sinks.stderr);
      }
    }),
    Object.freeze({
      name: FabricIntrinsics.NAME,
      // The one shared object, whose `iota` has this place's sequence
      // number (`FabricIntrinsics.SEQUENCE`), and so stands in for the one
      // made here.
      make: () => FabricIntrinsics.INSTANCE
    })
  ]);

  /**
   * @type {ReadonlyArray<string>} The names of the built-in objects, in the
   * order of their sequence numbers, `-1` first.
   */
  static NAMES = Object.freeze(BuiltIns.#TABLE.map(({ name }) => name));

  /**
   * Makes the built-in objects of a vat, as the bindings of its standard
   * global environment: each object under its name, in the order of
   * {@link BuiltIns.NAMES}. A stream is made only if it is given a print
   * sink; with none, the vat has no such stream, and its name is not bound.
   *
   * @param {IotaFactory} iotaFactory The vat's maker of `iota`s, which the
   *   function `iota` makes its `iota`s with.
   * @param {object} [sinks] The print sinks of the streams: `stdout` and
   *   `stderr`, each where what a program prints to the stream of that name
   *   goes (see `FabricStream`), or `null` (the default) if the vat has no
   *   such stream.
   * @returns {Map<string, BaseFabricValue>} The bindings.
   */
  static make(iotaFactory, sinks = {}) {
    if ((sinks === null) || (typeof sinks !== 'object')) {
      throw FabrivalArgumentError.mustBe('sinks', 'object');
    }

    const { stdout = null, stderr = null, ...rest } =
      /** @type {{ stdout?: ?PrintSink, stderr?: ?PrintSink }} */ (sinks);
    const unknown = Object.keys(rest);

    if (unknown.length !== 0) {
      throw FabrivalArgumentError.unknownOption('sinks', unknown[0]);
    }

    const allSinks = Object.freeze({ stdout, stderr });
    const result   = new Map();
    let   sequence = -1n;

    for (const { name, make } of BuiltIns.#TABLE) {
      const value = make(iotaFactory, new FabricIota(sequence, name), allSinks);

      if (value !== null) {
        result.set(name, value);
      }

      sequence--;
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
