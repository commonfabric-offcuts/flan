import { FabricString } from '@this/data-model';

import { ReadOptions } from '#p/ReadOptions';
import { FabricDataFormat } from '#x/FabricDataFormat';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/**
 * The format `string`, as a data format: text, read as `string` values, a
 * string at a time as the option `split` says, or with `toEnd` all the text
 * left as one.
 */
export class StringDataFormat extends FabricDataFormat {
  /**
   * Constructs an instance.
   */
  constructor() {
    super(ReadOptions.STRING);
  }

  /**
   * Applies the model method `read`: reads the next string from an input
   * stream, or with the option `toEnd`, all the text left.
   *
   * @param {BaseFabricValue} stream The stream, an `InputStream`.
   * @param {?BaseFabricValue} [options] The options, a `record` value; an
   *   optional argument (see `_prot_optionalArguments()`).
   * @returns {?FabricString} The string, or `null` (`void`) if the input has
   *   none left (never, with `toEnd`).
   */
  _model_read(stream, options = null) {
    const input = FabricDataFormat.inputStreamArgument('read', 1, stream);
    const read  = ReadOptions.fromOptions(
      FabricDataFormat.optionsArgument('read', 2, options), this.formatName);

    return read.toEnd
      ? new FabricString(input.readRestText())
      : input.readSplit(read.newline, read.terminated);
  }

  static {
    this._prot_optionalArguments('read', 1);
    Object.freeze(this);
  }
}
