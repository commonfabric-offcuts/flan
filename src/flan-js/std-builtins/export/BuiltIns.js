import { FabricFunction, FabricIota } from '@this/data-model';
import { FlanArgError } from '@this/error';
import {
  FabricBreaker, FabricFileSystem, FabricInputStream, FabricIntrinsics,
  FabricOutputStream, FabricTerminal
} from '@this/std-core';

import { FabricCore } from '#x/FabricCore';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/** @typedef {import('@this/std-core').FileOpener} FileOpener */
/** @typedef {import('@this/std-core').ByteSource} ByteSource */
/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/** @typedef {import('@this/std-core').PrintSink} PrintSink */
/** @typedef {import('@this/std-core').TerminalFacility} TerminalFacility */

/**
 * @typedef {{ stdout: ?PrintSink, stderr: ?PrintSink, stdin: ?ByteSource,
 * fileSystem: ?FileOpener, exit: boolean, terminal: ?TerminalFacility,
 * intrinsics: FabricIntrinsics }}
 * TypeStreams What a vat's host supplies, by name: the print sinks of its
 * output streams, the byte source of its input stream, and the file opener
 * of its file system, each `null` if the vat has no such object; whether
 * the vat has an exit breaker, which only a host that catches its escape
 * gives it; the facility its terminal object reaches the controlling
 * terminal through, `null` for none (the vat has a terminal object either
 * way); and the intrinsics its evaluations are prepared with.
 */
/**
 * @typedef {{ stdout?: ?PrintSink, stderr?: ?PrintSink, stdin?: ?ByteSource,
 * fileSystem?: ?FileOpener, exit?: boolean, terminal?: ?TerminalFacility,
 * intrinsics?: FabricIntrinsics }}
 * TypeStreamOptions What {@link BuiltIns.make} is given, each optional.
 */
/**
 * @typedef {{ name: string, sequence: bigint, make: (iotaFactory:
 * IotaFactory, iota: FabricIota, streams: TypeStreams) => ?BaseFabricValue }}
 * TypeBuiltIn A built-in object: its name, which is the name of its `iota`
 * and the name it is bound under; its `iota`'s sequence number; and a
 * function that makes it, with the `iota` which is its own, or yields `null`
 * if the vat has none.
 */

/**
 * The built-in objects, per the manual's runtime chapter: the function
 * `iota`, the output streams `stdout` and `stderr`, the intrinsics object
 * (`FabricIntrinsics`), whose methods the comparison, arithmetic, and
 * bitwise operators and the computed instance, array, and record literals
 * parse to calls of, the input stream `stdin`, and
 * the file system `fileSystem` (`FabricFileSystem`), the exit breaker
 * `exit` (`FabricBreaker.makeExit`), the terminal object `terminal`
 * (`FabricTerminal`), which every vat has; and `core`
 * (`FabricCore`), the system's things for general use, which is data and so
 * has no `iota`. Each vat makes its own, as the bindings of its standard
 * global environment ({@link BuiltIns.make}), but for the intrinsics object,
 * which is the one every vat shares.
 *
 * The `iota` of a built-in object has a negative sequence number, fixed per
 * object whether or not the vat has the object (a stream or file system it
 * has no sink, source, or opener for), as the convention among this
 * project's implementations has it (see "Built-in objects' sequence
 * numbers" in `docs/development/implementation-notes.md`): `-1` through
 * `-5` for the first five, then `-14` for `fileSystem`, after the built-in
 * classes' numbers, `-15` for `exit`, and `-18` for `terminal`, after the
 * `Terminal` class's.
 */
export class BuiltIns {
  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<TypeBuiltIn>} The built-in objects, in the order of
   * their sequence numbers, `-1` first, highest to lowest.
   */
  static #TABLE = Object.freeze([
    Object.freeze({
      name:     'iota',
      sequence: -1n,
      make: (/** @type {IotaFactory} */ iotaFactory,
          /** @type {FabricIota} */ iota) => {
        return new FabricFunction(iota, 0, () => iotaFactory.makeIota());
      }
    }),
    Object.freeze({
      name:     'stdout',
      sequence: -2n,
      make: (/** @type {IotaFactory} */ iotaFactory_unused,
          /** @type {FabricIota} */ iota,
          /** @type {TypeStreams} */ streams) => {
        return (streams.stdout === null)
          ? null
          : new FabricOutputStream(iota, streams.stdout);
      }
    }),
    Object.freeze({
      name:     'stderr',
      sequence: -3n,
      make: (/** @type {IotaFactory} */ iotaFactory_unused,
          /** @type {FabricIota} */ iota,
          /** @type {TypeStreams} */ streams) => {
        return (streams.stderr === null)
          ? null
          : new FabricOutputStream(iota, streams.stderr);
      }
    }),
    Object.freeze({
      name:     FabricIntrinsics.NAME,
      sequence: FabricIntrinsics.SEQUENCE,
      // The vat's intrinsics, by default the one shared standard set, whose
      // `iota` has this place's sequence number
      // (`FabricIntrinsics.SEQUENCE`), and so stands in for the one made
      // here.
      make: (/** @type {IotaFactory} */ iotaFactory_unused,
          /** @type {FabricIota} */ iota_unused,
          /** @type {TypeStreams} */ streams) => streams.intrinsics
    }),
    Object.freeze({
      name:     'stdin',
      sequence: -5n,
      make: (/** @type {IotaFactory} */ iotaFactory_unused,
          /** @type {FabricIota} */ iota,
          /** @type {TypeStreams} */ streams) => {
        return (streams.stdin === null)
          ? null
          : new FabricInputStream(iota, streams.stdin);
      }
    }),
    // After the built-in classes' numbers (`-6` through `-13`), which
    // followed `stdin`'s.
    Object.freeze({
      name:     'fileSystem',
      sequence: -14n,
      make: (/** @type {IotaFactory} */ iotaFactory,
          /** @type {FabricIota} */ iota,
          /** @type {TypeStreams} */ streams) => {
        return (streams.fileSystem === null)
          ? null
          : new FabricFileSystem(iota, iotaFactory, streams.fileSystem);
      }
    }),
    Object.freeze({
      name:     FabricBreaker.EXIT_NAME,
      sequence: -15n,
      make: (/** @type {IotaFactory} */ iotaFactory_unused,
          /** @type {FabricIota} */ iota,
          /** @type {TypeStreams} */ streams) => {
        return streams.exit ? FabricBreaker.makeExit(iota) : null;
      }
    }),
    // After the emit function's number (`-16`, made per run of a top-level
    // program) and the `Terminal` class's (`-17`). Every vat has one: with
    // no facility, it answers as "no terminal."
    Object.freeze({
      name:     FabricTerminal.NAME,
      sequence: -18n,
      make: (/** @type {IotaFactory} */ iotaFactory_unused,
          /** @type {FabricIota} */ iota,
          /** @type {TypeStreams} */ streams) => {
        return new FabricTerminal(iota, streams.terminal);
      }
    })
  ]);

  /**
   * @type {ReadonlyArray<string>} The names of the built-in objects, in the
   * order of their sequence numbers, `-1` first, highest to lowest.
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
   *   function `iota`, and the file system for the streams it opens, make
   *   their `iota`s with.
   * @param {object} [streams] What the host supplies: `stdout` and
   *   `stderr`, each the print sink where what a program prints to the
   *   stream of that name goes (see `FabricOutputStream`); `stdin`, the byte
   *   source the stream of that name reads from (see `FabricInputStream`);
   *   and `fileSystem`, the file opener the file system of that name opens
   *   files with (see `FabricFileSystem`); each `null` (the default) if the
   *   vat has no such object; and `exit`, whether the vat has an exit
   *   breaker (`false` by default), which only a host that catches its
   *   escape at a program's top should ask for (see
   *   `FabricBreaker#exitStatusOf()`); and `terminal`, the facility the
   *   terminal object reaches the controlling terminal through (see
   *   `FabricTerminal`), `null` (the default) for none, in which case the
   *   terminal object answers as "no terminal."; and `intrinsics`, the
   *   intrinsics the vat's evaluations are prepared with, bound as
   *   `intrinsics` (`FabricIntrinsics.STANDARD` by default).
   * @returns {Map<string, BaseFabricValue>} The bindings.
   */
  static make(iotaFactory, streams = {}) {
    if ((streams === null) || (typeof streams !== 'object')) {
      throw FlanArgError.mustBe('streams', 'object');
    }

    const {
      stdout = null, stderr = null, stdin = null, fileSystem = null,
      exit = false, terminal = null, intrinsics = FabricIntrinsics.STANDARD,
      ...rest
    } = /** @type {TypeStreamOptions} */ (streams);
    const unknown = Object.keys(rest);

    if (unknown.length !== 0) {
      throw FlanArgError.unknownOption('streams', unknown[0]);
    } else if (typeof exit !== 'boolean') {
      throw FlanArgError.mustBe('streams.exit', 'boolean');
    } else if (!(intrinsics instanceof FabricIntrinsics)) {
      throw FlanArgError.mustBe('streams.intrinsics', 'FabricIntrinsics');
    }

    const allStreams = Object.freeze(
      { stdout, stderr, stdin, fileSystem, exit, terminal, intrinsics });
    const result     = new Map();

    for (const { name, sequence, make } of BuiltIns.#TABLE) {
      const value =
        make(iotaFactory, new FabricIota(sequence, name), allStreams);

      if (value !== null) {
        result.set(name, value);
      }
    }

    result.set('core', FabricCore.INSTANCE);

    return result;
  }

  static {
    Object.freeze(this);
  }
}
