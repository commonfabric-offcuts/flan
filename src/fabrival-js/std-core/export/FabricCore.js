import {
  FabricClass, FabricFunction, FabricInstance, FabricRecord, FabricSymbol
} from '@this/data-model';

import { FabricEscaper } from '#x/FabricEscaper';
import { FabricFileSystem } from '#x/FabricFileSystem';
import { FabricInputStream } from '#x/FabricInputStream';
import { FabricIntrinsics } from '#x/FabricIntrinsics';
import { FabricOutputStream } from '#x/FabricOutputStream';

/**
 * The runtime library's `core`: the system's namespace for general use, as
 * the standard global of that name. (The intrinsics object, by contrast, is
 * for the calls that parsing generates, not for general use.) For now it
 * holds the built-in classes, by name. It is an `instance` tagged
 * {@link FabricCore.TAG}, in the `core.` namespace, whose payload is a
 * record of those classes by name; the getter call of each name
 * (`core.Function` and so on) is a shortcut to that payload field. Like
 * `FabricGlobals`, it is a runtime value, not a type of its own: data, with
 * no `iota`. The one instance, {@link FabricCore.INSTANCE}, is shared by
 * every vat.
 */
export class FabricCore extends FabricInstance {
  /**
   * Constructs the instance. Only {@link FabricCore.INSTANCE} is made.
   */
  constructor() {
    super(FabricCore.TAG, new FabricRecord([
      ['Base',         FabricClass.BASE],
      ['Class',        FabricClass.CLASS],
      ['Escaper',      FabricEscaper.CLASS],
      ['FileSystem',   FabricFileSystem.CLASS],
      ['Function',     FabricFunction.CLASS],
      ['InputStream',  FabricInputStream.CLASS],
      ['Intrinsics',   FabricIntrinsics.CLASS],
      ['OutputStream', FabricOutputStream.CLASS]
    ]));
  }

  //
  // Instance members
  //

  /** @returns {FabricClass} The model method `get Base`. */
  ['_model_get Base']() {
    return FabricClass.BASE;
  }

  /** @returns {FabricClass} The model method `get Class`. */
  ['_model_get Class']() {
    return FabricClass.CLASS;
  }

  /** @returns {FabricClass} The model method `get Escaper`. */
  ['_model_get Escaper']() {
    return FabricEscaper.CLASS;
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
