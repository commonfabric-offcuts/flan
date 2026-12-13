import { FabricClass, FabricObject } from '@this/data-model';
import { PrintFormat } from '@this/std-print';

import { FabricDataFormat } from '#x/FabricDataFormat';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */

/**
 * The `debug` that shows object state (see the manual's page on
 * `DebugState`): an `object` of class `DebugState`, the one a host grants
 * as `debugState`, whose `write` writes a value in the `debug` form as
 * `core:dataFormats`' `debug` does, but an object of a class a program
 * defines with its state after it, a record of its instance variables
 * (`#object(Point) { x: 3, y: 4 }`). Showing state is a powerful
 * capability, so this is an object a vat is granted, not a data format
 * value (those are data, which anyone could make); it has no `read` or
 * `parse`. It crosses into another vat by being made again there, so it
 * renders that vat's own objects.
 */
export class FabricDebugState extends FabricObject {
  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * Applies the model method `write`: writes a value to an output stream in
   * the `debug` form, showing the state of an object of a class a program
   * defines, followed by a newline, with the print options given as keyword
   * arguments (those of `debug`'s `write`).
   *
   * @param {BaseFabricValue} stream The stream, an `OutputStream`.
   * @param {BaseFabricValue} value The value.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments (see `_prot_keywordArgs()`), or `null` for none.
   * @returns {null} `void`.
   */
  _model_write(stream, value, keywords = null) {
    return FabricDataFormat.writeTo(
      PrintFormat.DEBUG, stream, value, keywords, true);
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'DebugState';

  /** @type {FabricClass} The class of these objects, `DebugState`. */
  static CLASS = FabricClass.define('DebugState', -76n);

  /** @type {string} The name a host grants the object under. */
  static NAME = 'debugState';

  /** @type {bigint} The sequence number of the object's `iota`. */
  static SEQUENCE = -78n;

  static {
    this._prot_keywordArgs('write',
      ['layout', 'indent', 'prefixed', 'incrementalWrites', 'palette',
        'width']);
    Object.freeze(this);
  }
}
