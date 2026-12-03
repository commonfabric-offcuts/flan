import { ReadOptions } from '#p/ReadOptions';
import { FabricDataFormat } from '#x/FabricDataFormat';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#x/FabricInputStream').StreamParser} StreamParser */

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
   * Applies the model method `read`: reads the next value of a series from
   * an input stream, or with the option `toEnd`, the whole rest of the input
   * as exactly one value.
   *
   * @param {BaseFabricValue} stream The stream, an `InputStream`.
   * @param {?BaseFabricValue} [options] The options, a `record` value; an
   *   optional argument (see `_prot_optionalArguments()`).
   * @returns {?BaseFabricValue} The value, or `null` (`void`) if the input
   *   has none left (never, with `toEnd`).
   */
  _model_read(stream, options = null) {
    const input = FabricDataFormat.inputStreamArgument('read', 1, stream);
    const read  = ReadOptions.fromOptions(
      FabricDataFormat.optionsArgument('read', 2, options), this.formatName);

    return read.toEnd
      ? input.readWhole(this.#parser)
      : input.readNext(this.#parser);
  }

  /**
   * Applies the model method `write`: writes a value to an output stream in
   * the format, followed by a newline, with the print options given.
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
    this._prot_optionalArguments('read', 1);
    this._prot_optionalArguments('write', 1);
    Object.freeze(this);
  }
}
