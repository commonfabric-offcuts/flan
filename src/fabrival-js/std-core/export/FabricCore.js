import {
  FabricClass, FabricFunction, FabricInstance, FabricRecord, FabricSymbol
} from '@this/data-model';

import { FabricBreaker } from '#x/FabricBreaker';
import { FabricDataFormats } from '#x/FabricDataFormats';
import { FabricFileSystem } from '#x/FabricFileSystem';
import { FabricInputStream } from '#x/FabricInputStream';
import { FabricIntrinsics } from '#x/FabricIntrinsics';
import { FabricOutputStream } from '#x/FabricOutputStream';
import { FabricTerminal } from '#x/FabricTerminal';
import { FabricTty } from '#x/FabricTty';

/**
 * The runtime library's `core`: the system's namespace for general use, as
 * the standard global of that name. (The intrinsics object, by contrast, is
 * for the calls that parsing generates, not for general use.) It holds the
 * built-in classes, by name, the data formats, as `dataFormats` (see
 * `FabricDataFormats`), and terminal palettes, as `tty` (see `FabricTty`).
 * It is an `instance` tagged {@link FabricCore.TAG}, in the `core.`
 * namespace, whose payload is a record of those by name; the getter call of
 * each name (`core.Function`, `core.dataFormats`, and so on) is a shortcut
 * to that payload field. Like `FabricGlobals`, it is a runtime value, not a
 * type of its own: data, with no `iota`. The one instance,
 * {@link FabricCore.INSTANCE}, is shared by every vat.
 */
export class FabricCore extends FabricInstance {
  /**
   * Constructs the instance. Only {@link FabricCore.INSTANCE} is made.
   */
  constructor() {
    super(FabricCore.TAG, new FabricRecord([
      ['Base',         FabricClass.BASE],
      ['Breaker',      FabricBreaker.CLASS],
      ['Class',        FabricClass.CLASS],
      ['FileSystem',   FabricFileSystem.CLASS],
      ['Function',     FabricFunction.CLASS],
      ['InputStream',  FabricInputStream.CLASS],
      ['Intrinsics',   FabricIntrinsics.CLASS],
      ['OutputStream', FabricOutputStream.CLASS],
      ['Terminal',     FabricTerminal.CLASS],
      ['dataFormats',  FabricDataFormats.INSTANCE],
      ['tty',          FabricTty.INSTANCE]
    ]));
  }

  //
  // Instance members
  //

  /** @returns {FabricClass} The model method `get Base`. */
  ['_model_get Base']() {
    return FabricClass.BASE;
  }

  /** @returns {FabricClass} The model method `get Breaker`. */
  ['_model_get Breaker']() {
    return FabricBreaker.CLASS;
  }

  /** @returns {FabricClass} The model method `get Class`. */
  ['_model_get Class']() {
    return FabricClass.CLASS;
  }

  /** @returns {FabricClass} The model method `get FileSystem`. */
  ['_model_get FileSystem']() {
    return FabricFileSystem.CLASS;
  }

  /** @returns {FabricClass} The model method `get Function`. */
  ['_model_get Function']() {
    return FabricFunction.CLASS;
  }

  /** @returns {FabricClass} The model method `get InputStream`. */
  ['_model_get InputStream']() {
    return FabricInputStream.CLASS;
  }

  /** @returns {FabricClass} The model method `get Intrinsics`. */
  ['_model_get Intrinsics']() {
    return FabricIntrinsics.CLASS;
  }

  /** @returns {FabricClass} The model method `get OutputStream`. */
  ['_model_get OutputStream']() {
    return FabricOutputStream.CLASS;
  }

  /** @returns {FabricClass} The model method `get Terminal`. */
  ['_model_get Terminal']() {
    return FabricTerminal.CLASS;
  }

  /**
   * @returns {FabricDataFormats} The model method `get dataFormats`: the
   * data formats, by name.
   */
  ['_model_get dataFormats']() {
    return FabricDataFormats.INSTANCE;
  }

  /**
   * @returns {FabricTty} The model method `get tty`: terminal palettes.
   */
  ['_model_get tty']() {
    return FabricTty.INSTANCE;
  }

  //
  // Static members
  //

  /**
   * @type {FabricSymbol} The tag, `@core.Core`: in the `core.` namespace,
   * with no version, since it is not for interchange.
   */
  static TAG = new FabricSymbol('core.Core');

  /** @type {FabricCore} The one instance. */
  static INSTANCE = new FabricCore();

  static {
    // Deliberately not registered: this is an `instance`, not a type.
    Object.freeze(this);
  }
}
