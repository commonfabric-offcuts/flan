import { IotaFactory } from '@this/data-model';
import { FlanArgError, SourceName } from '@this/error';
import {
  FabricFileSystem, FabricInputStream, FabricOutputStream, FabricTerminal,
  FabricVats
} from '@this/std-core';

import { FabricDebugger } from '#x/FabricDebugger';
import { FabricDebuggerFormat } from '#x/FabricDebuggerFormat';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/std-core').ByteSource} ByteSource */
/** @typedef {import('@this/std-core').FileOpener} FileOpener */
/**
 * @typedef {ReturnType<typeof FabricInputStream.makeState>} InputStreamState
 */
/**
 * @typedef {ReturnType<typeof FabricOutputStream.makeState>} OutputStreamState
 */
/** @typedef {import('@this/std-core').PrintSink} PrintSink */
/** @typedef {import('@this/std-core').TerminalFacility} TerminalFacility */
/** @typedef {import('@this/std-core').VatFacility} VatFacility */

/**
 * @typedef {{
 *   stdout: ?OutputStreamState,
 *   stderr: ?OutputStreamState,
 *   stdin: ?InputStreamState,
 *   fileSystem: ?FileOpener,
 *   hasTerminal: boolean,
 *   terminal: ?TerminalFacility,
 *   vats: ?VatFacility,
 *   debugger: boolean
 * }} TypeFacilities What a vat's built-in grant objects are made from: the
 * shared stream states of `stdout`, `stderr`, and `stdin`, the file opener of
 * `fileSystem`, and the vat maker of `vats`, each `null` if there is no such
 * object; whether the vat has a `terminal` (`hasTerminal`) and the facility it
 * reaches the controlling terminal through (`null` for "no terminal"); and
 * whether there is a `debugger`.
 */
/**
 * @typedef {{
 *   stdout?: ?PrintSink,
 *   stderr?: ?PrintSink,
 *   stdin?: ?ByteSource,
 *   fileSystem?: ?FileOpener,
 *   terminal?: ?TerminalFacility,
 *   vats?: ?VatFacility,
 *   debugger?: boolean
 * }} TypeFacilityOptions What {@link BuiltIns.facilitiesOf} is given, each
 * optional.
 */
/**
 * @typedef {{
 *   name: string,
 *   present: (facilities: TypeFacilities) => boolean,
 *   make: (iotaFactory: IotaFactory, facilities: TypeFacilities) =>
 *     BaseFabricValue
 * }} TypeBuiltIn A built-in grant object: its name (the name of its `iota`
 * and its key in a vat's grant), whether the given facilities ask for it, and
 * a function that constructs it, minting its `iota` (and any owned sub-object
 * `iota`, such as `debugger.format`) from `iotaFactory`.
 */

/**
 * The built-in grant objects, per the manual's `flan/grant.md`, "The built-in
 * objects": the output streams `stdout` and `stderr`, the input stream `stdin`,
 * the file system `fileSystem` (`FabricFileSystem`), the terminal object
 * `terminal` (`FabricTerminal`), `vats` (`FabricVats`), and the capability
 * which shows objects' state, `debugger` (`FabricDebugger`, with its `format`).
 * (A vat's `intrinsics` and its exit breaker `exit` are not in its grant: each
 * vat makes them separately, right before these.)
 *
 * A host describes the facilities it grants via {@link BuiltIns.facilitiesOf},
 * which depends on no vat, and each `Vat` constructs its own built-in objects
 * from those facilities via {@link BuiltIns.makeObjects}, minting their
 * `iota`s from its own `IotaFactory` in the order in which a grant's objects
 * are numbered, that of their keys, {@link BuiltIns.NAMES}, before any program
 * runs.
 * Capabilities a host does not grant are omitted and consume no sequence
 * numbers.
 */
export class BuiltIns {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<TypeBuiltIn>} The built-in grant objects, in the
   * order of their names, in which a vat mints their `iota`s.
   */
  static #TABLE = Object.freeze([
    Object.freeze({
      name:    FabricDebugger.NAME,
      present: (/** @type {TypeFacilities} */ f) => f.debugger,
      make:    (/** @type {IotaFactory} */ iotas) =>
        new FabricDebugger(
          iotas.makeIota(FabricDebugger.NAME),
          iotas.makeIota(FabricDebuggerFormat.NAME))
    }),
    Object.freeze({
      name:    'fileSystem',
      present: (/** @type {TypeFacilities} */ f) => (f.fileSystem !== null),
      make:    (/** @type {IotaFactory} */ iotas,
          /** @type {TypeFacilities} */ f) =>
        new FabricFileSystem(
          iotas.makeIota('fileSystem'), iotas,
          /** @type {FileOpener} */ (f.fileSystem))
    }),
    Object.freeze({
      name:    'stderr',
      present: (/** @type {TypeFacilities} */ f) => (f.stderr !== null),
      make:    (/** @type {IotaFactory} */ iotas,
          /** @type {TypeFacilities} */ f) =>
        new FabricOutputStream(
          iotas.makeIota('stderr'), /** @type {OutputStreamState} */ (f.stderr))
    }),
    Object.freeze({
      name:    'stdin',
      present: (/** @type {TypeFacilities} */ f) => (f.stdin !== null),
      make:    (/** @type {IotaFactory} */ iotas,
          /** @type {TypeFacilities} */ f) =>
        new FabricInputStream(
          iotas.makeIota('stdin'), /** @type {InputStreamState} */ (f.stdin))
    }),
    Object.freeze({
      name:    'stdout',
      present: (/** @type {TypeFacilities} */ f) => (f.stdout !== null),
      make:    (/** @type {IotaFactory} */ iotas,
          /** @type {TypeFacilities} */ f) =>
        new FabricOutputStream(
          iotas.makeIota('stdout'), /** @type {OutputStreamState} */ (f.stdout))
    }),
    Object.freeze({
      name:    FabricTerminal.NAME,
      present: (/** @type {TypeFacilities} */ f) => f.hasTerminal,
      make:    (/** @type {IotaFactory} */ iotas,
          /** @type {TypeFacilities} */ f) =>
        new FabricTerminal(iotas.makeIota(FabricTerminal.NAME), f.terminal)
    }),
    Object.freeze({
      name:    FabricVats.NAME,
      present: (/** @type {TypeFacilities} */ f) => (f.vats !== null),
      make:    (/** @type {IotaFactory} */ iotas,
          /** @type {TypeFacilities} */ f) =>
        new FabricVats(
          iotas.makeIota(FabricVats.NAME), iotas,
          /** @type {VatFacility} */ (f.vats))
    })
  ]);

  /**
   * @type {ReadonlyArray<string>} The names of the built-in grant objects, in
   * order.
   */
  static NAMES = Object.freeze(BuiltIns.#TABLE.map(({ name }) => name));

  /**
   * @type {TypeFacilities} Empty host facilities: no streams, no file system,
   * no terminal, no `vats`, and no `debugger`.
   */
  static NO_FACILITIES = Object.freeze({
    stdout:      null,
    stderr:      null,
    stdin:       null,
    fileSystem:  null,
    hasTerminal: false,
    terminal:    null,
    vats:        null,
    debugger:    false
  });

  /**
   * Validates and normalizes host facility options into an immutable
   * {@link TypeFacilities} record.
   *
   * @param {TypeFacilityOptions} [options] The host's facilities.
   * @param {boolean} [hasTerminal] Whether the vat grants a `terminal` object
   *   (`true` by default, answering as "no terminal" when `terminal` is
   *   `null`).
   * @returns {TypeFacilities} The validated facilities.
   */
  static facilitiesOf(options = {}, hasTerminal = true) {
    if ((options === null) || (typeof options !== 'object')) {
      throw FlanArgError.mustBe('options', 'object');
    } else if (typeof hasTerminal !== 'boolean') {
      throw FlanArgError.mustBe('hasTerminal', 'boolean');
    }

    const {
      stdout = null, stderr = null, stdin = null, fileSystem = null,
      terminal = null, vats = null, debugger: hasDebugger = false, ...rest
    } = options;
    const unknown = Object.keys(rest);

    if (unknown.length !== 0) {
      throw FlanArgError.unknownOption('options', unknown);
    } else if ((stdout !== null) && !BuiltIns.#isPrintSink(stdout)) {
      throw FlanArgError.mustBe('options.stdout', 'PrintSink|null');
    } else if ((stderr !== null) && !BuiltIns.#isPrintSink(stderr)) {
      throw FlanArgError.mustBe('options.stderr', 'PrintSink|null');
    } else if ((stdin !== null) && (typeof stdin?.read !== 'function')) {
      throw FlanArgError.mustBe('options.stdin', 'ByteSource|null');
    } else if ((fileSystem !== null) && !BuiltIns.#isFileOpener(fileSystem)) {
      throw FlanArgError.mustBe('options.fileSystem', 'FileOpener|null');
    } else if ((terminal !== null) && !BuiltIns.#isTerminalFacility(terminal)) {
      throw FlanArgError.mustBe('options.terminal', 'TerminalFacility|null');
    } else if ((vats !== null) && (typeof vats?.make !== 'function')) {
      throw FlanArgError.mustBe('options.vats', 'VatFacility|null');
    } else if (typeof hasDebugger !== 'boolean') {
      throw FlanArgError.mustBe('options.debugger', 'boolean');
    }

    return Object.freeze({
      stdout:      (stdout === null)
        ? null
        : FabricOutputStream.makeState(stdout),
      stderr:      (stderr === null)
        ? null
        : FabricOutputStream.makeState(stderr),
      stdin:       (stdin === null)
        ? null
        : FabricInputStream.makeState(stdin, SourceName.STDIN),
      fileSystem, hasTerminal, terminal, vats,
      debugger:    hasDebugger
    });
  }

  /**
   * Makes a vat's built-in grant objects from the host's facilities, minting
   * each object's `iota` from `iotaFactory` in the order of
   * {@link BuiltIns.NAMES}. Absent facilities are omitted and take no `iota`.
   *
   * @param {IotaFactory} iotaFactory The vat's maker of `iota`s.
   * @param {TypeFacilities} facilities The validated host facilities.
   * @returns {Map<string, BaseFabricValue>} The objects, by name.
   */
  static makeObjects(iotaFactory, facilities) {
    if (!(iotaFactory instanceof IotaFactory)) {
      throw FlanArgError.mustBe('iotaFactory', 'IotaFactory');
    }

    const result = new Map();

    for (const { name, present, make } of BuiltIns.#TABLE) {
      if (present(facilities)) {
        result.set(name, make(iotaFactory, facilities));
      }
    }

    return result;
  }

  /**
   * Gets the names of the built-in grant objects that {@link
   * BuiltIns.makeObjects} will make for the given facilities, in the order of
   * {@link BuiltIns.NAMES}.
   *
   * @param {TypeFacilities} facilities The host facilities.
   * @returns {Array<string>} The names.
   */
  static namesOf(facilities) {
    const names = [];

    for (const { name, present } of BuiltIns.#TABLE) {
      if (present(facilities)) {
        names.push(name);
      }
    }

    return names;
  }

  /**
   * Checks whether a value satisfies the `FileOpener` shape.
   *
   * @param {*} value The value.
   * @returns {boolean} Whether it does.
   */
  static #isFileOpener(value) {
    return (typeof value === 'object')
      && (typeof value.openSource === 'function')
      && (typeof value.openOutput === 'function')
      && (typeof value.kindOf === 'function');
  }

  /**
   * Checks whether a value satisfies the `PrintSink` shape.
   *
   * @param {*} value The value.
   * @returns {boolean} Whether it does.
   */
  static #isPrintSink(value) {
    return (typeof value === 'object')
      && (typeof value.printStr === 'function')
      && (typeof value.printValue === 'function');
  }

  /**
   * Checks whether a value satisfies the `TerminalFacility` shape.
   *
   * @param {*} value The value.
   * @returns {boolean} Whether it does.
   */
  static #isTerminalFacility(value) {
    return (typeof value === 'object')
      && (typeof value.isPresent === 'function')
      && (typeof value.queryBackground === 'function');
  }

  static {
    Object.freeze(this);
  }
}
