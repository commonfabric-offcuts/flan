import {
  FabricClass, FabricFunction, FabricIota, FabricRecord
} from '@this/data-model';
import {
  FabricBreaker, FabricFileSystem, FabricInputStream, FabricIntrinsics,
  FabricOutputStream, FabricTerminal, FabricTty
} from '@this/std-core';

import { FabricDataFormats } from '#x/FabricDataFormats';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/**
 * The `core:` import sources, per the manual's runtime chapter: the system's
 * namespaces, which hold only values that are the same in every vat (so
 * that they can be shared across vats), each a `record` of its bindings by
 * name. `core:base` holds the built-in classes; `core:dataFormats`, the data
 * formats; `core:tty`, the terminal palettes and the functions on them; and
 * `core:intrinsics`, the intrinsics object an evaluation is prepared with,
 * as `intrinsics`. The naked scheme, `core:`, holds those namespaces, each
 * the record its own source is, by name (`base`, `dataFormats`,
 * `intrinsics`, `tty`), and nothing else.
 *
 * The records are made once, but for those which hold the intrinsics, which
 * are a parameter of evaluation: those are made for each set of intrinsics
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
   * @type {FabricRecord} `core:base`: the built-in classes, by name, each
   * the static `CLASS` of its object class.
   */
  static #BASE = new FabricRecord([
    ['Base',         FabricClass.BASE],
    ['Breaker',      FabricBreaker.CLASS],
    ['Class',        FabricClass.CLASS],
    ['FileSystem',   FabricFileSystem.CLASS],
    ['Function',     FabricFunction.CLASS],
    ['InputStream',  FabricInputStream.CLASS],
    ['Intrinsics',   FabricIntrinsics.CLASS],
    ['OutputStream', FabricOutputStream.CLASS],
    ['Terminal',     FabricTerminal.CLASS]
  ]);

  /** @type {FabricRecord} `core:dataFormats`: the data formats, by name. */
  static #DATA_FORMATS =
    /** @type {FabricRecord} */ (FabricDataFormats.INSTANCE.payload);

  /**
   * @type {FabricRecord} `core:tty`: the default palettes, and the functions
   * on palettes, each calling the method of `core.tty` of its name. Each
   * function is a built-in object, shared by every vat, with a sequence
   * number of its own (see "Built-in objects' sequence numbers" in the
   * implementation notes).
   */
  static #TTY = new FabricRecord([
    ['defaultPalettes',
      /** @type {FabricRecord} */ (FabricTty.INSTANCE.payload)
        .getElseNull('defaultPalettes')],
    ['modeOf', CoreSources.#ttyFunction('modeOf', -19n, 1)],
    ['overlayPalette', CoreSources.#ttyFunction('overlayPalette', -20n, 2)],
    ['resolvePalette', CoreSources.#ttyFunction('resolvePalette', -21n, 2)]
  ]);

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
          ['base',        CoreSources.#BASE],
          ['dataFormats', CoreSources.#DATA_FORMATS],
          ['intrinsics',  ofIntrinsics],
          ['tty',         CoreSources.#TTY]
        ])]
      ]);

      CoreSources.#withIntrinsics.set(intrinsics, result);
    }

    return result;
  }

  /**
   * Makes the function of `core:tty` for a method of `core.tty`.
   *
   * @param {string} name The method's name, which is the function's.
   * @param {bigint} sequence The function's `iota`'s sequence number.
   * @param {number} arity How many arguments it takes.
   * @returns {FabricFunction} The function.
   */
  static #ttyFunction(name, sequence, arity) {
    const tty    = /** @type {*} */ (FabricTty.INSTANCE);
    const method = tty[`_model_${name}`];

    return new FabricFunction(new FabricIota(sequence, name), arity,
      (/** @type {Array<BaseFabricValue>} */ ...args) =>
        method.apply(tty, args));
  }

  static {
    Object.freeze(this);
  }
}
