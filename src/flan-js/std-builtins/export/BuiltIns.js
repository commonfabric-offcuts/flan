import { FabricFunction, IotaFactory } from '@this/data-model';
import { FlanArgError } from '@this/error';
import {
  FabricBreaker, FabricFileSystem, FabricInputStream, FabricOutputStream,
  FabricTerminal, FabricVats
} from '@this/std-core';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/** @typedef {import('@this/std-core').FileOpener} FileOpener */
/** @typedef {import('@this/std-core').ByteSource} ByteSource */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/std-core').PrintSink} PrintSink */
/** @typedef {import('@this/std-core').TerminalFacility} TerminalFacility */
/** @typedef {import('@this/std-core').VatFacility} VatFacility */

/**
 * @typedef {{ stdout: ?PrintSink, stderr: ?PrintSink, stdin: ?ByteSource,
 * exit: boolean, terminal: ?TerminalFacility, fileSystem: ?FileOpener,
 * vats: ?VatFacility }}
 * TypeFacilities What the objects are made from, by name: the print sinks
 * of the output streams, the byte source of the input stream, the file
 * opener of the file system, and the vat maker of `vats`, each `null` if
 * there is no such object;
 * whether there is an exit breaker, which only a host that catches its
 * escape asks for; and the facility the terminal object reaches the
 * controlling terminal through, `null` for none (there is a terminal object
 * either way).
 */
/**
 * @typedef {{ stdout?: ?PrintSink, stderr?: ?PrintSink, stdin?: ?ByteSource,
 * exit?: boolean, terminal?: ?TerminalFacility }} TypeHostOptions What
 * {@link BuiltIns.makeHostObjects} is given, each optional.
 */
/**
 * @typedef {{ name: string, sequence: bigint, ofVat: boolean, make:
 * (iotaFactory: ?IotaFactory, iota: FabricIota, facilities:
 * TypeFacilities) => ?BaseFabricValue }} TypeBuiltIn A built-in object: its
 * name, which is the name of its `iota` and the name `cap:` holds it under;
 * its `iota`'s sequence number; whether a vat makes it (it mints identities
 * from the vat's sequence) rather than its host; and a function that makes
 * it, with the `iota` which is its own, or yields `null` if there is none.
 */

/**
 * The built-in objects, per the manual's runtime chapter, which a vat's
 * `cap:` import source holds: the function `iota`, the output streams
 * `stdout` and `stderr`, the input stream `stdin`, the file system
 * `fileSystem` (`FabricFileSystem`), the exit breaker `exit`
 * (`FabricBreaker.makeExit`), and the terminal object `terminal`
 * (`FabricTerminal`).
 *
 * They are of two kinds. Most depend on no vat, and a host makes them
 * ({@link BuiltIns.makeHostObjects}) for the import resolution it hands a
 * vat (see `Vat`). Two mint identities from a vat's own sequence, and so
 * only the vat can make them ({@link BuiltIns.makeVatObjects}): `iota`,
 * and `fileSystem`, whose opened streams get their `iota`s from the vat; the
 * vat makes the latter around the host's file opener, the host's capability
 * to open files. No name is bound in a program's global environment, which
 * is empty: a program imports what it uses.
 *
 * The `iota` of a built-in object has a negative sequence number, fixed per
 * object, as the convention among this project's implementations has it
 * (see "Built-in objects' sequence numbers" in
 * `docs/development/implementation-notes.md`): `-1` through `-3` for the
 * first three, `-5` for `stdin` (`-4` is the intrinsics object's, which
 * every vat shares), then `-14` for `fileSystem`, after the built-in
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
      ofVat:    true,
      sequence: -1n,
      make: (/** @type {?IotaFactory} */ iotaFactory,
          /** @type {FabricIota} */ iota) => {
        const factory = /** @type {IotaFactory} */ (iotaFactory);

        return new FabricFunction(iota, 0, () => factory.makeIota());
      }
    }),
    Object.freeze({
      name:     'stdout',
      ofVat:    false,
      sequence: -2n,
      make: (/** @type {?IotaFactory} */ iotaFactory_unused,
          /** @type {FabricIota} */ iota,
          /** @type {TypeFacilities} */ facilities) => {
        return (facilities.stdout === null)
          ? null
          : new FabricOutputStream(iota, facilities.stdout);
      }
    }),
    Object.freeze({
      name:     'stderr',
      ofVat:    false,
      sequence: -3n,
      make: (/** @type {?IotaFactory} */ iotaFactory_unused,
          /** @type {FabricIota} */ iota,
          /** @type {TypeFacilities} */ facilities) => {
        return (facilities.stderr === null)
          ? null
          : new FabricOutputStream(iota, facilities.stderr);
      }
    }),
    Object.freeze({
      name:     'stdin',
      ofVat:    false,
      sequence: -5n,
      make: (/** @type {?IotaFactory} */ iotaFactory_unused,
          /** @type {FabricIota} */ iota,
          /** @type {TypeFacilities} */ facilities) => {
        return (facilities.stdin === null)
          ? null
          : new FabricInputStream(iota, facilities.stdin);
      }
    }),
    // After the built-in classes' numbers (`-6` through `-13`), which
    // followed `stdin`'s.
    Object.freeze({
      name:     'fileSystem',
      ofVat:    true,
      sequence: -14n,
      make: (/** @type {?IotaFactory} */ iotaFactory,
          /** @type {FabricIota} */ iota,
          /** @type {TypeFacilities} */ facilities) => {
        return (facilities.fileSystem === null)
          ? null
          : new FabricFileSystem(iota,
            /** @type {IotaFactory} */ (iotaFactory), facilities.fileSystem);
      }
    }),
    Object.freeze({
      name:     FabricBreaker.EXIT_NAME,
      ofVat:    false,
      sequence: -15n,
      make: (/** @type {?IotaFactory} */ iotaFactory_unused,
          /** @type {FabricIota} */ iota,
          /** @type {TypeFacilities} */ facilities) => {
        return facilities.exit ? FabricBreaker.makeExit(iota) : null;
      }
    }),
    // After the emit function's number (`-16`, made per run of a top-level
    // program) and the `Terminal` class's (`-17`). Every vat has one: with
    // no facility, it answers as "no terminal."
    Object.freeze({
      name:     FabricTerminal.NAME,
      ofVat:    false,
      sequence: -18n,
      make: (/** @type {?IotaFactory} */ iotaFactory_unused,
          /** @type {FabricIota} */ iota,
          /** @type {TypeFacilities} */ facilities) => {
        return new FabricTerminal(iota, facilities.terminal);
      }
    }),
    // After the built-in classes `Vat` (`-67`) and `Vats` (`-68`).
    Object.freeze({
      name:     FabricVats.NAME,
      ofVat:    true,
      sequence: -69n,
      make: (/** @type {?IotaFactory} */ iotaFactory,
          /** @type {FabricIota} */ iota,
          /** @type {TypeFacilities} */ facilities) => {
        return (facilities.vats === null)
          ? null
          : new FabricVats(iota,
            /** @type {IotaFactory} */ (iotaFactory), facilities.vats);
      }
    })
  ]);

  /**
   * @type {ReadonlyArray<string>} The names of the built-in objects, in the
   * order of their sequence numbers, `-1` first, highest to lowest.
   */
  static NAMES = Object.freeze(BuiltIns.#TABLE.map(({ name }) => name));

  /**
   * @type {ReadonlyArray<string>} The names of the built-in objects a vat
   * makes itself (they mint identities from its sequence), in the order of
   * their sequence numbers.
   */
  static VAT_NAMES = Object.freeze(
    BuiltIns.#TABLE.filter(({ ofVat }) => ofVat).map(({ name }) => name));

  /**
   * Makes the built-in objects a host makes, which depend on no vat: each
   * under its name, in the order of {@link BuiltIns.NAMES}. A stream is
   * made only if it is given its print sink or byte source; with none,
   * there is no such stream, and its name is absent. The terminal object is
   * always made.
   *
   * @param {object} [options] What the host supplies: `stdout` and
   *   `stderr`, each the print sink where what a program prints to the
   *   stream of that name goes (see `FabricOutputStream`); `stdin`, the byte
   *   source the stream of that name reads from (see `FabricInputStream`);
   *   each `null` (the default) for none; `exit`, whether there is an exit
   *   breaker (`false` by default), which only a host that catches its
   *   escape at a program's top should ask for (see
   *   `FabricBreaker#exitStatusOf()`); and `terminal`, the facility the
   *   terminal object reaches the controlling terminal through (see
   *   `FabricTerminal`), `null` (the default) for none, in which case the
   *   terminal object answers as "no terminal."
   * @returns {Map<string, BaseFabricValue>} The objects, by name.
   */
  static makeHostObjects(options = {}) {
    if ((options === null) || (typeof options !== 'object')) {
      throw FlanArgError.mustBe('options', 'object');
    }

    const {
      stdout = null, stderr = null, stdin = null, exit = false,
      terminal = null, ...rest
    } = /** @type {TypeHostOptions} */ (options);
    const unknown = Object.keys(rest);

    if (unknown.length !== 0) {
      throw FlanArgError.unknownOption('options', unknown[0]);
    } else if (typeof exit !== 'boolean') {
      throw FlanArgError.mustBe('options.exit', 'boolean');
    }

    return BuiltIns.#make(false, null, Object.freeze(
      { stdout, stderr, stdin, exit, terminal, fileSystem: null, vats: null }));
  }

  /**
   * Makes the built-in objects a vat makes itself, which mint identities
   * from its sequence: `iota`, `fileSystem` if it is given a file opener,
   * and `vats` if it is given a vat maker. Each is under its name, in the
   * order of {@link BuiltIns.NAMES}.
   *
   * @param {IotaFactory} iotaFactory The vat's maker of `iota`s, which the
   *   function `iota`, the file system for the streams it opens, and `vats`
   *   for the vats it makes, make their `iota`s with.
   * @param {?FileOpener} [fileOpener] The host's file opener, which the file
   *   system opens files with (see `FabricFileSystem`), or `null` (the
   *   default) for no file system.
   * @param {?VatFacility} [vatMaker] The host's vat maker, which `vats` makes
   *   vats with (see `FabricVats`), or `null` (the default) for no `vats`.
   * @returns {Map<string, BaseFabricValue>} The objects, by name.
   */
  static makeVatObjects(iotaFactory, fileOpener = null, vatMaker = null) {
    return BuiltIns.#make(true, iotaFactory, Object.freeze({
      stdout: null, stderr: null, stdin: null, exit: false, terminal: null,
      fileSystem: fileOpener, vats: vatMaker
    }));
  }

  /**
   * Makes the built-in objects of one kind.
   *
   * @param {boolean} ofVat Whether to make those a vat makes.
   * @param {?IotaFactory} iotaFactory The vat's maker of `iota`s, if
   *   `ofVat`.
   * @param {TypeFacilities} facilities What they are made from.
   * @returns {Map<string, BaseFabricValue>} The objects, by name.
   */
  static #make(ofVat, iotaFactory, facilities) {
    const result = new Map();

    for (const { name, sequence, ofVat: entryOfVat, make } of BuiltIns.#TABLE) {
      if (entryOfVat !== ofVat) {
        continue;
      }

      const value =
        make(iotaFactory, IotaFactory.builtIn(sequence, name), facilities);

      if (value !== null) {
        result.set(name, value);
      }
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
