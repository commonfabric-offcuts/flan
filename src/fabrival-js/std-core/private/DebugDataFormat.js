import { PrintFormat } from '@this/std-print';

import { FabricDataFormat } from '#x/FabricDataFormat';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/**
 * The `debug` form, as a data format: write-only, since nothing reads it
 * back, so it has a `write` and no `read`.
 */
export class DebugDataFormat extends FabricDataFormat {
  /**
   * Constructs an instance.
   */
  constructor() {
    super(PrintFormat.DEBUG);
  }

  /**
   * Applies the model method `write`: writes a value to an output stream in
   * the `debug` form, followed by a newline, with the print options given.
   *
   * @param {BaseFabricValue} stream The stream, an `OutputStream`.
   * @param {BaseFabricValue} value The value.
   * @param {?BaseFabricValue} [options] The options, a `record` value; an
   *   optional argument (see `_prot_optionalArguments()`).
   * @returns {null} `void`.
   */
  _model_write(stream, value, options = null) {
    return FabricDataFormat.writeTo(this.formatName, stream, value, options);
  }

  static {
    this._prot_optionalArguments('write', 1);
    Object.freeze(this);
  }
}
