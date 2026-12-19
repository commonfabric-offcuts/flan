import { FabricString } from '@this/data-model';

import { ReadOptions } from '#p/ReadOptions';
import { StreamReaders } from '#p/StreamReaders';
import { FabricDataFormat } from '#x/FabricDataFormat';
import { FabricFormatReader } from '#x/FabricFormatReader';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/**
 * The format `string`, as a data format: text, read as `string` values, via
 * `.reader(stream, split: ?split)` a string at a time, or `.readToEnd(stream)`
 * for all the text left as one string.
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
   * Applies the model method `reader`: makes a {@link FabricFormatReader}
   * that reads strings split from a rewindable stream (or forwarder) as the
   * keyword argument `split` says (`@newlineSeparated` by default).
   *
   * @param {BaseFabricValue} stream The stream, a `RewindableInputStream` or
   *   `Forwarder`.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments (see `_prot_keywordArgs()`), or `null` for none.
   * @returns {FabricFormatReader} The reader object.
   */
  _model_reader(stream, keywords = null) {
    const read  = ReadOptions.fromOptions(
      FabricDataFormat.keywordsRecord(keywords), this.formatName, 'keyword');
    const input = FabricDataFormat.rewindableStreamArg('reader', 1, stream);
    const iota  = FabricDataFormat.currentIotaFactory().makeIota();

    return FabricFormatReader.forString(
      iota, input, read.newline, read.terminated);
  }

  /**
   * Applies the model method `readToEnd`: reads the whole rest of an input
   * stream (or forwarder) as one UTF-8 `string` (empty if already at EOF).
   *
   * @param {BaseFabricValue} stream The stream, an `InputStream` or
   *   `Forwarder`.
   * @returns {FabricString} The string.
   */
  _model_readToEnd(stream) {
    const input = FabricDataFormat.inputStreamArg('readToEnd', 1, stream);

    return this._prot_inFormat(
      () => new FabricString(StreamReaders.readRestText(input)));
  }

  static {
    this._prot_keywordArgs('parse', ['path']);
    this._prot_keywordArgs('reader', ['split']);
    Object.freeze(this);
  }
}
