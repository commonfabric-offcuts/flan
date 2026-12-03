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
   * stream, split as the keyword argument `split` says, or with `toEnd:
   * true`, all the text left.
   *
   * @param {BaseFabricValue} stream The stream, an `InputStream`.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments (see `_prot_keywordArgs()`), or `null` for none.
   * @returns {?FabricString} The string, or `null` (`void`) if the input has
   *   none left (never, with `toEnd`).
   */
  _model_read(stream, keywords = null) {
    const input = FabricDataFormat.inputStreamArgument('read', 1, stream);
    const read  = ReadOptions.fromOptions(
      FabricDataFormat.keywordsRecord(keywords), this.formatName, 'keyword');

    return read.toEnd
      ? new FabricString(input.readRestText())
      : input.readSplit(read.newline, read.terminated);
  }

  static {
    this._prot_keywordArgs('read', ['split', 'toEnd']);
    Object.freeze(this);
  }
}
