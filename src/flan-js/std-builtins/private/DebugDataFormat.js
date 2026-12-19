import { PrintFormat } from '@this/std-print';

import { FabricDataFormat } from '#x/FabricDataFormat';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/**
 * The `debug` form, as a data format: write-only, since nothing reads it
 * back, so it has `write` and no `reader`, `readToEnd`, or `parse`.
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
   * the `debug` form, followed by a newline, with the print options given as
   * keyword arguments.
   *
   * @param {BaseFabricValue} stream The stream, an `OutputStream`.
   * @param {BaseFabricValue} value The value.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments (see `_prot_keywordArgs()`), or `null` for none.
   * @returns {null} `void`.
   */
  _model_write(stream, value, keywords = null) {
    return FabricDataFormat.writeTo(this.formatName, stream, value, keywords);
  }

  static {
    this._prot_keywordArgs('write',
      ['layout', 'indent', 'prefixed', 'incrementalWrites', 'palette',
        'width']);
    Object.freeze(this);
  }
}
