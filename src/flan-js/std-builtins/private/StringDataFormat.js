import { FabricString } from '@this/data-model';

import { ReadOptions } from '#p/ReadOptions';
import { StreamReaders } from '#p/StreamReaders';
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
    const read = ReadOptions.fromOptions(
      FabricDataFormat.keywordsRecord(keywords), this.formatName, 'keyword');

    if (read.toEnd) {
      const input = FabricDataFormat.inputStreamArg('read', 1, stream);

      return this._prot_inFormat(
        () => new FabricString(StreamReaders.readRestText(input)));
    }

    const input = FabricDataFormat.rewindableStreamArg('read', 1, stream);

    return this._prot_inFormat(() => {
      const text = StreamReaders.readSplit(
        input, read.newline, read.terminated);

      return (text === null) ? null : new FabricString(text);
    });
  }

  static {
    this._prot_keywordArgs('parse', ['path']);
    this._prot_keywordArgs('read', ['split', 'toEnd']);
    Object.freeze(this);
  }
}
