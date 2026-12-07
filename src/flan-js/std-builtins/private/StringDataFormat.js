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
   * Applies the model method `parse`: the whole text as one `string`: a
   * `string` as it is, or a `blob` decoded as UTF-8 (see
   * {@link FabricDataFormat.parseArgs}).
   *
   * @param {BaseFabricValue} text The text, a `string` or `blob`.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments (see `_prot_keywordArgs()`), or `null` for none.
   * @returns {FabricString} The string.
   */
  _model_parse(text, keywords = null) {
    return this._prot_inFormat(() => {
      const args = FabricDataFormat.parseArgs(text, keywords);

      return (text instanceof FabricString)
        ? text
        : new FabricString(args.text);
    });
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
    const input = FabricDataFormat.inputStreamArg('read', 1, stream);
    const read  = ReadOptions.fromOptions(
      FabricDataFormat.keywordsRecord(keywords), this.formatName, 'keyword');

    return this._prot_inFormat(() => (read.toEnd
      ? new FabricString(input.readRestText())
      : input.readSplit(read.newline, read.terminated)));
  }

  static {
    this._prot_keywordArgs('parse', ['path']);
    this._prot_keywordArgs('read', ['split', 'toEnd']);
    Object.freeze(this);
  }
}
