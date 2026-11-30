import { BaseFabricValue, FabricClass, FabricObject } from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { PrintFormat, PrintTextStyle } from '@this/std-print';

/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/data-model').FabricString} FabricString */

/**
 * @typedef {{ printStr: (text: string, style: ?PrintTextStyle) => void,
 * printValue: (value: BaseFabricValue, format: PrintFormat) => void }}
 * PrintSink Where a stream's output goes, which whatever makes the stream
 * supplies: `printStr()` writes text as it is, and `printValue()` writes a
 * value in a format, followed by a newline. A `printStr()` style which is
 * not `null`, and a format's `style` and `width`, are the program's request
 * for styled or laid-out text, which the print sink honors or refuses:
 * `@this/std-print`'s `ValueFormatter.printedStringOf()` and
 * `ValuePrinter` make the text either way, and report what they cannot
 * render by. (A print sink which takes only the text prints it plain.)
 */

/**
 * An output stream, per the manual's runtime chapter: an object which is a
 * place to print to, such as the standard output. It is a value of type
 * `object`, of the class which has the methods `printStr` and `printValue`.
 * Where the output goes is its print sink, which whatever made the stream
 * supplied.
 */
export class FabricOutputStream extends FabricObject {
  /** @type {PrintSink} Where the output goes. */
  #sink;

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The stream's `iota`.
   * @param {PrintSink} sink Where the output goes.
   */
  constructor(iota, sink) {
    super(iota);

    if ((typeof sink?.printStr !== 'function')
        || (typeof sink?.printValue !== 'function')) {
      throw FabrivalArgumentError.mustBe('sink', 'PrintSink');
    }

    this.#sink = sink;
  }

  //
  // Instance members
  //

  /**
   * Applies the model method `printStr`: writes a string's content to the
   * stream, as it is, with nothing added; in a style, if the options ask
   * for one ({@link PrintTextStyle.fromOptions}).
   *
   * @param {BaseFabricValue} string The string, a `string` value.
   * @param {?BaseFabricValue} [options] The options, a `record` value; an
   *   optional argument (see `_prot_optionalArguments()`).
   * @returns {null} No value.
   * @throws {FabrivalRuntimeError} Thrown if the first argument is not a
   *   string or has an unpaired surrogate, or if the options are not as
   *   described.
   */
  _model_printStr(string, options = null) {
    BaseFabricValue.mustBeValue(string);

    if (string.typeName !== 'string') {
      throw FabrivalRuntimeError.methodArgumentType(
        'printStr', 1, 'string', string.typeName);
    }

    const text = /** @type {FabricString} */ (string).value;

    if (!FabricOutputStream.#isWellFormed(text)) {
      throw FabrivalRuntimeError.cannotPrintUnpairedSurrogate();
    }

    let style = null;

    if (options !== null) {
      BaseFabricValue.mustBeValue(options);

      if (options.typeName !== 'record') {
        throw FabrivalRuntimeError.methodArgumentType(
          'printStr', 2, 'record', options.typeName);
      }

      style = PrintTextStyle.fromOptions(options);
    }

    this.#sink.printStr(text, style);

    return null;
  }

  /**
   * Applies the model method `printValue`: writes a value to the stream in
   * a format, followed by a newline. The format is what the options give
   * ({@link PrintFormat.fromOptions}), its style included, or
   * {@link PrintFormat.DEFAULT} with none.
   *
   * @param {BaseFabricValue} value The value.
   * @param {?BaseFabricValue} [options] The options, a `record` value; an
   *   optional argument (see `_prot_optionalArguments()`).
   * @returns {null} No value.
   * @throws {FabrivalRuntimeError} Thrown if the options are not as
   *   described, or if the value cannot be written in the format.
   */
  _model_printValue(value, options = null) {
    BaseFabricValue.mustBeValue(value);

    let format = PrintFormat.DEFAULT;

    if (options !== null) {
      BaseFabricValue.mustBeValue(options);

      if (options.typeName !== 'record') {
        throw FabrivalRuntimeError.methodArgumentType(
          'printValue', 2, 'record', options.typeName);
      }

      format = PrintFormat.fromOptions(options);
    }

    this.#sink.printValue(value, format);

    return null;
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'OutputStream';

  /** @type {FabricClass} The class of these objects, `OutputStream`. */
  static CLASS = FabricClass.define('OutputStream', -9n);

  /**
   * Indicates whether a string has no unpaired surrogate, and so can be
   * written as UTF-8.
   *
   * @param {string} text The string.
   * @returns {boolean} `true` iff it has none.
   */
  static #isWellFormed(text) {
    return !/[\ud800-\udfff]/u.test(text);
  }

  static {
    this._prot_optionalArguments('printStr', 1);
    this._prot_optionalArguments('printValue', 1);
    Object.freeze(this);
  }
}
