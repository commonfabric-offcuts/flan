import { ReadOptions } from '#p/ReadOptions';
import { StreamReaders } from '#p/StreamReaders';
import { FabricDataFormat } from '#x/FabricDataFormat';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/std-core').StreamParser} StreamParser */

/**
 * A value format, as a data format: FVAL1, FVJ1, JSON, or JSON with
 * comments, which reads values with its codec's parser and writes them as
 * an output stream's print sink does.
 */
export class ValueDataFormat extends FabricDataFormat {
  /** @type {StreamParser} The codec's parser. */
  #parser;

  /**
   * Constructs an instance.
   *
   * @param {string} name The format's name, one of `ReadOptions.FORMATS`
   *   other than `string`.
   * @param {StreamParser} parser The codec's parser.
   */
  constructor(name, parser) {
    super(name);

    this.#parser = parser;
  }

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
   * Applies the model method `read`: reads the next value of a series from
   * an input stream, or with the keyword argument `toEnd: true`, the whole
   * rest of the input as exactly one value.
   *
   * @param {BaseFabricValue} stream The stream, an `InputStream`.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments (see `_prot_keywordArgs()`), or `null` for none.
   * @returns {?BaseFabricValue} The value, or `null` (`void`) if the input
   *   has none left (never, with `toEnd`).
   */
  _model_read(stream, keywords = null) {
    const read = ReadOptions.fromOptions(
      FabricDataFormat.keywordsRecord(keywords), this.formatName, 'keyword');

    if (read.toEnd) {
      const input = FabricDataFormat.inputStreamArg('read', 1, stream);

      return this._prot_inFormat(
        () => StreamReaders.readWhole(input, this.#parser));
    }

    const input = FabricDataFormat.rewindableStreamArg('read', 1, stream);

    return this._prot_inFormat(
      () => StreamReaders.readNext(input, this.#parser));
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

  static {
    this._prot_keywordArgs('parse', ['path']);
    this._prot_keywordArgs('read', ['toEnd']);
    this._prot_keywordArgs('write',
      ['layout', 'indent', 'prefixed', 'incrementalWrites', 'palette',
        'width']);
    Object.freeze(this);
  }
}
