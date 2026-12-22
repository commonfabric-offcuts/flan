import { FabricClass, SystemIotas } from '@this/data-model';

import { WholeStreamReader } from '#p/WholeStreamReader';
import { FabricDataFormat } from '#x/FabricDataFormat';
import { FabricFormatReader } from '#x/FabricFormatReader';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#x/FabricDataFormat').StreamParser} StreamParser */

/**
 * A value format, as a data format, of class `ValueFormat`: FVAL1, FVJ1, JSON,
 * or JSON with comments, which reads values with its codec's parser and writes
 * them as an output stream's print sink does.
 */
export class FabricValueFormat extends FabricDataFormat {
  /** @type {StreamParser} The codec's parser. */
  #parser;

  /**
   * Constructs an instance.
   *
   * @param {string} name The format's name (`'fval1'`, `'fvj1'`, `'json'`, or
   *   `'jsonc'`).
   * @param {StreamParser} parser The codec's parser.
   */
  constructor(name, parser) {
    super(SystemIotas.sharedExport(
      FabricDataFormat.SOURCE, name));

    this.#parser = parser;
  }

  //
  // Instance members
  //

  /** @override */
  get parser() {
    return this.#parser;
  }

  /** @override */
  parseWhole(source, path) {
    return this.#parser.parseOne(source, path);
  }

  /**
   * Applies the model method `parse`: parses a whole text as exactly one
   * value of the format, as a `whole-file` read does (see
   * {@link FabricDataFormat.parseArgs} for the text and its designation).
   *
   * @param {BaseFabricValue} text The text, a `string` or `blob`.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments (see `_prot_keywordArgs()`), or `null` for none.
   * @returns {BaseFabricValue} The value.
   */
  _model_parse(text, keywords = null) {
    return this._prot_inFormat(() => {
      const args = FabricDataFormat.parseArgs(text, keywords);

      return this.parseWhole(args.text, args.path);
    });
  }

  /**
   * Applies the model method `reader`: makes a {@link FabricFormatReader}
   * that reads a series of values in this format from a rewindable stream (or
   * forwarder), one per `.read()` call.
   *
   * @param {BaseFabricValue} stream The stream, a `RewindableInputStream` or
   *   `Forwarder`.
   * @returns {FabricFormatReader} The reader object.
   */
  _model_reader(stream) {
    const input = FabricDataFormat.rewindableStreamArg('reader', 1, stream);
    const iota  = FabricDataFormat.currentIotaFactory().makeIota();

    return FabricFormatReader.forValue(
      iota, this.formatName, input, this.#parser);
  }

  /**
   * Applies the model method `readToEnd`: reads the whole rest of an input
   * stream (or forwarder) as exactly one value of this format.
   *
   * @param {BaseFabricValue} stream The stream, an `InputStream` or
   *   `Forwarder`.
   * @returns {BaseFabricValue} The value.
   */
  _model_readToEnd(stream) {
    const input = FabricDataFormat.inputStreamArg('readToEnd', 1, stream);

    return this._prot_inFormat(
      () => WholeStreamReader.readWhole(input, this.#parser));
  }

  /**
   * Applies the model method `write`: writes a value to an output stream in
   * the format, followed by a newline, with the print options given as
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

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'ValueFormat';

  /** @type {FabricClass} The class of these objects, `ValueFormat`. */
  static CLASS = FabricClass.define('ValueFormat', FabricDataFormat.CLASS);

  static {
    this._prot_keywordArgs('parse', ['path']);
    this._prot_keywordArgs('write',
      ['layout', 'indent', 'prefixed', 'incrementalWrites', 'palette',
        'width']);
    Object.freeze(this);
  }
}
