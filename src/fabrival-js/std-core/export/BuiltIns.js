import { FabricFunction, FabricIota } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { FabricCore } from '#x/FabricCore';
import { FabricInputStream } from '#x/FabricInputStream';
import { FabricIntrinsics } from '#x/FabricIntrinsics';
import { FabricOutputStream } from '#x/FabricOutputStream';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/** @typedef {import('#x/FabricInputStream').ByteSource} ByteSource */
/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/** @typedef {import('#x/FabricOutputStream').PrintSink} PrintSink */

/**
 * @typedef {{ stdout: ?PrintSink, stderr: ?PrintSink, stdin: ?ByteSource }}
 * TypeStreams The print sinks of a vat's output streams and the byte source
 * of its input stream, by name, each `null` if the vat has no such stream.
 */
/**
 * @typedef {{ stdout?: ?PrintSink, stderr?: ?PrintSink, stdin?: ?ByteSource }}
 * TypeStreamOptions The streams {@link BuiltIns.make} is given, each optional.
 */
/**
 * @typedef {{ name: string, make: (iotaFactory: IotaFactory, iota: FabricIota,
 * streams: TypeStreams) => ?BaseFabricValue }} TypeBuiltIn A built-in object:
 * its name, which is the name of its `iota` and the name it is bound under,
 * and a function that makes it, with the `iota` which is its own, or yields
 * `null` if the vat has none.
 */

/**
 * The built-in objects, per the manual's runtime chapter: the function
 * `iota`, the output streams `stdout` and `stderr`, the intrinsics object
 * (`FabricIntrinsics`), whose methods the comparison operators and instances
 * with expressions in them parse to calls of, and the input stream
 * `stdin`; and `core` (`FabricCore`), the system's things for general use,
 * which is data and so has no `iota`. Each vat makes its own, as the
 * bindings of its standard global environment ({@link BuiltIns.make}), but
 * for the intrinsics object, which is the one every vat shares.
 *
 * The `iota` of a built-in object has a negative sequence number, `-1` for
 * the first in {@link BuiltIns.NAMES} and one less for each after it,
 * whether or not the vat has the object (a stream it has no sink or source
 * for), as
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
          /** @type {FabricIota} */ iota,
          /** @type {TypeStreams} */ streams) => {
        return (streams.stdout === null)
          ? null
          : new FabricOutputStream(iota, streams.stdout);
      }
    }),
    Object.freeze({
      name: 'stderr',
      make: (/** @type {IotaFactory} */ iotaFactory_unused,
          /** @type {FabricIota} */ iota,
          /** @type {TypeStreams} */ streams) => {
        return (streams.stderr === null)
          ? null
          : new FabricOutputStream(iota, streams.stderr);
      }
    }),
    Object.freeze({
      name: FabricIntrinsics.NAME,
      // The one shared object, whose `iota` has this place's sequence
      // number (`FabricIntrinsics.SEQUENCE`), and so stands in for the one
      // made here.
      make: () => FabricIntrinsics.INSTANCE
    }),
    Object.freeze({
      name: 'stdin',
      make: (/** @type {IotaFactory} */ iotaFactory_unused,
          /** @type {FabricIota} */ iota,
          /** @type {TypeStreams} */ streams) => {
        return (streams.stdin === null)
          ? null
          : new FabricInputStream(iota, streams.stdin);
      }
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
   * {@link BuiltIns.NAMES}, then `core` (`FabricCore`). A stream is
   * made only if it is given its print sink or byte source; with none, the
   * vat has no such stream, and its name is not bound.
   *
   * @param {IotaFactory} iotaFactory The vat's maker of `iota`s, which the
   *   function `iota` makes its `iota`s with.
   * @param {object} [streams] Where the streams' bytes go and come from:
   *   `stdout` and `stderr`, each the print sink where what a program prints
   *   to the stream of that name goes (see `FabricOutputStream`), and
   *   `stdin`, the byte source the stream of that name reads from (see
   *   `FabricInputStream`); each `null` (the default) if the vat has no such
   *   stream.
   * @returns {Map<string, BaseFabricValue>} The bindings.
   */
  static make(iotaFactory, streams = {}) {
    if ((streams === null) || (typeof streams !== 'object')) {
      throw FabrivalArgumentError.mustBe('streams', 'object');
    }

    const { stdout = null, stderr = null, stdin = null, ...rest } =
      /** @type {TypeStreamOptions} */ (streams);
    const unknown = Object.keys(rest);

    if (unknown.length !== 0) {
      throw FabrivalArgumentError.unknownOption('streams', unknown[0]);
    }

    const allStreams = Object.freeze({ stdout, stderr, stdin });
    const result     = new Map();
    let   sequence   = -1n;

    for (const { name, make } of BuiltIns.#TABLE) {
      const value =
        make(iotaFactory, new FabricIota(sequence, name), allStreams);

      if (value !== null) {
        result.set(name, value);
      }

      sequence--;
    }

    result.set('core', FabricCore.INSTANCE);

    return result;
  }

  static {
    Object.freeze(this);
  }
}
