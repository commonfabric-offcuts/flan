import {
  BaseFabricValue, FabricClass, FabricString, SystemIotas
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { PrintFormat } from '@this/std-print';

import { WholeStreamReader } from '#p/WholeStreamReader';
import { FabricDataFormat } from '#x/FabricDataFormat';
import { FabricFormatReader } from '#x/FabricFormatReader';

/**
 * The format `string`, as a data format, of class `StringFormat`: text, read as
 * `string` values, via `.reader(stream, split: ?split)` a string at a time, or
 * `.readToEnd(stream)` for all the text left as one string.
 */
export class FabricStringFormat extends FabricDataFormat {
  /**
   * Constructs an instance.
   */
  constructor() {
    super(SystemIotas.sharedExport(
      FabricDataFormat.SOURCE, FabricStringFormat.NAME));
  }

  //
  // Instance members
  //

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
    let split = FabricStringFormat.#NEWLINE_SEPARATED;

    if (keywords !== null) {
      for (const [key, value] of keywords) {
        if (key === 'split') {
          split = PrintFormat.symbolOption(key, value, 'keyword');

          if (!FabricStringFormat.#SPLITS.includes(split)) {
            throw FlanRuntimeError.unknownReadSplit(split);
          }
        } else {
          throw FlanRuntimeError.unknownOption(
            BaseFabricValue.keysNotTaken(keywords.keys(),
              (k) => (k === 'split')),
            'keyword');
        }
      }
    }

    const input      = FabricDataFormat.rewindableStreamArg('reader', 1, stream);
    const iota       = FabricDataFormat.currentIotaFactory().makeIota();
    const newline    = split.startsWith('newline');
    const terminated = split.endsWith('Terminated');

    return FabricFormatReader.forString(iota, input, newline, terminated);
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
      () => new FabricString(WholeStreamReader.readRestText(input).text));
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'StringFormat';

  /** @type {FabricClass} The class of these objects, `StringFormat`. */
  static CLASS = FabricClass.define('StringFormat', FabricDataFormat.CLASS);

  /** @type {string} This format's name. */
  static NAME = 'string';

  /** @type {string} Default split: strings between newlines. */
  static #NEWLINE_SEPARATED = 'newlineSeparated';

  /** @type {ReadonlyArray<string>} Valid `split:` symbol names. */
  static #SPLITS = Object.freeze([
    FabricStringFormat.#NEWLINE_SEPARATED, 'newlineTerminated',
    'nullSeparated', 'nullTerminated'
  ]);

  static {
    this._prot_keywordArgs('parse', ['path']);
    this._prot_keywordArgs('reader', ['split']);
    Object.freeze(this);
  }
}
