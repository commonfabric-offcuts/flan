import { FabricClass, FabricFunction, FabricRecord } from '@this/data-model';
import {
  FabricBreaker, FabricError, FabricErrors, FabricFileSystem, FabricForwarder,
  FabricGuard, FabricGuards, FabricInputStream, FabricIntrinsics,
  FabricLoader, FabricOutputStream, FabricRewindableInputStream,
  FabricStreamMark, FabricTerminal, FabricTty, FabricVat, FabricVats
} from '@this/std-core';

import { FabricDataFormat } from '#x/FabricDataFormat';
import { FabricDataFormats } from '#x/FabricDataFormats';
import { FabricDebugFormat } from '#x/FabricDebugFormat';
import { FabricDebugger } from '#x/FabricDebugger';
import { FabricDebuggerFormat } from '#x/FabricDebuggerFormat';
import { FabricFlanCodeFormat } from '#x/FabricFlanCodeFormat';
import { FabricFormatReader } from '#x/FabricFormatReader';
import { FabricImplementation } from '#x/FabricImplementation';
import { FabricStringFormat } from '#x/FabricStringFormat';
import { FabricValueFormat } from '#x/FabricValueFormat';

/**
 * The `core:` import sources, per the manual's `flan/imports.md`, "Sources":
 * the system's namespaces, which hold only values that are the same in every
 * vat (so that they can be shared across vats), each a `record` of its bindings
 * by name. `core:base` holds the built-in classes; `core:dataFormats`, the data
 * formats; `core:errors`, the functions on errors' parts; `core:guards`, the
 * built-in guard constructors; `core:implementation`, what the implementation
 * says of itself (its build and its limits); `core:tty`, the terminal palettes
 * and the functions on them; and `core:intrinsics`, a set of intrinsics, as
 * `intrinsics` (the standard set, as `ImportSources` gives it, the same in
 * every vat). The naked scheme, `core:`, holds those namespaces, each the
 * record its own source is, by name (`base`, `dataFormats`, `errors`, `guards`,
 * `implementation`, `intrinsics`, `tty`), and nothing else.
 *
 * The records are made once, but for those which hold the intrinsics, which
 * are an option of evaluation: those are made for each set of intrinsics
 * asked about (the standard set's once).
 */
export class CoreSources {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {string} The scheme of these sources. */
  static SCHEME = 'core';

  /**
   * @type {FabricRecord} `core:base`: the built-in classes, by name: `Any`,
   * `Value`, `Object`, the class of each data type's values and of
   * `iota`s, and each object class's static `CLASS`.
   */
  static #BASE = new FabricRecord([
    ['Any',                   FabricClass.ANY],
    ['Breaker',               FabricBreaker.CLASS],
    ['Class',                 FabricClass.CLASS],
    ['DataFormat',            FabricDataFormat.CLASS],
    ['DebugFormat',           FabricDebugFormat.CLASS],
    ['Debugger',              FabricDebugger.CLASS],
    ['DebuggerFormat',        FabricDebuggerFormat.CLASS],
    ['Error',                 FabricError.CLASS],
    ['FileSystem',            FabricFileSystem.CLASS],
    ['FlanCodeFormat',        FabricFlanCodeFormat.CLASS],
    ['FormatReader',          FabricFormatReader.CLASS],
    ['Forwarder',             FabricForwarder.CLASS],
    ['Function',              FabricFunction.CLASS],
    ['Guard',                 FabricGuard.CLASS],
    ['InputStream',           FabricInputStream.CLASS],
    ['Intrinsics',            FabricIntrinsics.CLASS],
    ['Loader',                FabricLoader.CLASS],
    ['Object',                FabricClass.OBJECT],
    ['OutputStream',          FabricOutputStream.CLASS],
    ['RewindableInputStream', FabricRewindableInputStream.CLASS],
    ['StreamMark',            FabricStreamMark.CLASS],
    ['StringFormat',          FabricStringFormat.CLASS],
    ['Terminal',              FabricTerminal.CLASS],
    ['Value',                 FabricClass.VALUE],
    ['ValueFormat',           FabricValueFormat.CLASS],
    ['Vat',                   FabricVat.CLASS],
    ['Vats',                  FabricVats.CLASS],
    ...FabricClass.TYPE_CLASSES.map((cls) => [cls.classNameString, cls])
  ]);

  /** @type {FabricRecord} `core:dataFormats`: the data formats, by name. */
  static #DATA_FORMATS = FabricDataFormats.RECORD;

  /** @type {FabricRecord} `core:errors`: the functions on errors' parts. */
  static #ERRORS = FabricErrors.RECORD;

  /** @type {FabricRecord} `core:guards`: the built-in guard constructors. */
  static #GUARDS = FabricGuards.RECORD;

  /**
   * @type {FabricRecord} `core:implementation`: the implementation's build
   * and limits.
   */
  static #IMPLEMENTATION = FabricImplementation.RECORD;

  /**
   * @type {FabricRecord} `core:tty`: the default palettes, and the functions
   * on palettes.
   */
  static #TTY = FabricTty.RECORD;

  /**
   * @type {WeakMap<FabricIntrinsics, Map<string, FabricRecord>>} The records
   * which hold a set of intrinsics, by set, each by path (`intrinsics` and
   * the naked scheme's, `''`).
   */
  static #withIntrinsics = new WeakMap();

  /**
   * Gets the record of a `core:` source, by its path.
   *
   * @param {string} path The path: what follows `core:`, possibly empty
   *   (the naked scheme).
   * @param {FabricIntrinsics} intrinsics The intrinsics the evaluation is
   *   prepared with, which `core:intrinsics` holds.
   * @returns {?FabricRecord} The record, or `null` if there is no such
   *   source.
   */
  static recordElseNull(path, intrinsics) {
    switch (path) {
      case 'base': {
        return CoreSources.#BASE;
      }

      case 'dataFormats': {
        return CoreSources.#DATA_FORMATS;
      }

      case 'errors': {
        return CoreSources.#ERRORS;
      }

      case 'guards': {
        return CoreSources.#GUARDS;
      }

      case 'implementation': {
        return CoreSources.#IMPLEMENTATION;
      }

      case 'tty': {
        return CoreSources.#TTY;
      }

      case '':
      case 'intrinsics': {
        return CoreSources.#intrinsicsRecords(intrinsics).get(path) ?? null;
      }

      default: {
        return null;
      }
    }
  }

  /**
   * Gets the records which hold a set of intrinsics, making them the first
   * time: `core:intrinsics`, and the naked scheme's.
   *
   * @param {FabricIntrinsics} intrinsics The intrinsics.
   * @returns {Map<string, FabricRecord>} The records, by path.
   */
  static #intrinsicsRecords(intrinsics) {
    let result = CoreSources.#withIntrinsics.get(intrinsics);

    if (result === undefined) {
      const ofIntrinsics = new FabricRecord([['intrinsics', intrinsics]]);

      result = new Map([
        ['intrinsics', ofIntrinsics],
        ['', new FabricRecord([
          ['base',           CoreSources.#BASE],
          ['dataFormats',    CoreSources.#DATA_FORMATS],
          ['errors',         CoreSources.#ERRORS],
          ['guards',         CoreSources.#GUARDS],
          ['implementation', CoreSources.#IMPLEMENTATION],
          ['intrinsics',     ofIntrinsics],
          ['tty',            CoreSources.#TTY]
        ])]
      ]);

      CoreSources.#withIntrinsics.set(intrinsics, result);
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
