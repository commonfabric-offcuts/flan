import {
  BaseFabricValue, FabricBlob, FabricBoolean, FabricClass, FabricInt,
  FabricObject, FabricRecord
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { PrintTextStyle } from '@this/std-print';
import { Utf8 } from '@this/util';

/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/data-model').FabricString} FabricString */
/** @typedef {import('@this/std-print').PrintFormat} PrintFormat */

/**
 * @typedef {{ printStr: (text: string, style: ?PrintTextStyle) => void,
 * printValue: (value: BaseFabricValue, format: PrintFormat) => void,
 * writeBytes?: (bytes: Uint8Array) => void, close?: () => void,
 * closed?: boolean, isTerminal?: boolean, columns?: ?number }}
 * PrintSink Where a stream's output goes, which whatever makes the stream
 * supplies: `printStr()` writes text as it is, and `printValue()` writes a
 * value in a format, followed by a newline. A `printStr()` style which is
 * not `null`, and a format's `style` and `width`, are the program's request
 * for styled or laid-out text, which the print sink honors or refuses:
 * `@this/std-print`'s `ValueFormatter.printedStringOf()` and
 * `ValuePrinter` make the text either way, and report what they cannot
 * render by. (A print sink which takes only the text prints it plain.)
 * Optionally, `writeBytes()` writes bytes as they are (a sink without it
 * takes bytes which are UTF-8 as text, through `printStr()`), `close()`
 * closes where the output goes, when the program closes the stream, and
 * `closed` says whether whatever made the sink has closed it, which may
 * become `true` (and then stays so) as the program runs: from then on, the
 * stream is closed, and a write to it is an error (absent meaning never).
 * And optionally, the host's facts about where the output goes: `isTerminal`,
 * whether it is a terminal (absent meaning not), and `columns`, the
 * terminal's width, if it is one and the host knows it (absent or `null`
 * meaning none).
 */

/**
 * An output stream, per the manual's runtime chapter: an object which is a
 * place to print to, such as the standard output. It is a value of type
 * `object`, of the class which has the methods `printStr`, `writeBytes`, and
 * `close`, and the getters `isTerminal` and `columns`, the host's facts
 * about where the output goes. Where the output goes is its print sink,
 * which whatever made the stream supplied. The stream knows no format:
 * writing a value is the business of a data format (see
 * `FabricDataFormat`), whose `write` takes the stream as its argument and
 * writes through the plain method {@link #writeValue}, the internal writing
 * interface, which no program reaches.
 */
export class FabricOutputStream extends FabricObject {
  /** @type {PrintSink} Where the output goes. */
  #sink;

  /** @type {boolean} Whether the program has closed the stream. */
  #closed = false;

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
      throw FlanArgError.mustBe('sink', 'PrintSink');
    }

    this.#sink = sink;
  }

  //
  // Instance members
  //

  /**
   * @returns {PrintSink} Where what the stream prints goes: what a stream
   * made again in another vat (see the manual's page on `vats`) prints
   * through too.
   */
  get sink() {
    return this.#sink;
  }

  /**
   * @returns {boolean} Whether the stream is closed: by the program (or the
   * host, at the end of a program), or by whatever made its sink, which
   * says so through the sink's `closed`.
   */
  get closed() {
    return this.#closed || (this.#sink.closed === true);
  }

  /**
   * Closes the stream, as the host does at the end of a program, which is
   * what the model method `close` does too. Closing a closed stream does
   * nothing.
   */
  close() {
    if (!this.closed) {
      this.#closed = true;
      this.#sink.close?.();
    }
  }

  /**
   * Writes a value to the stream in a format, followed by a newline, for a
   * data format's `write`: hands it to the print sink with the format, whose
   * style and width are the program's request (see `PrintSink`). This is
   * part of the internal writing interface, not a model method.
   *
   * @param {BaseFabricValue} value The value.
   * @param {PrintFormat} format The format.
   * @throws {FlanRuntimeError} Thrown if the stream is closed, or the
   *   value cannot be written in the format.
   */
  writeValue(value, format) {
    this.#checkOpen();
    this.#sink.printValue(value, format);
  }

  /**
   * Applies the model method `get columns`: the width of the terminal the
   * stream's output goes to, as the host gives it, or `void` if the output
   * is not a terminal or the host does not know its width. Reading it is
   * fine on a closed stream.
   *
   * @returns {?FabricInt} The width, or `null` for `void`.
   */
  ['_model_get columns']() {
    const columns = this.#sink.columns;

    return ((columns === undefined) || (columns === null)
        || !(this.#sink.isTerminal === true))
      ? null
      : FabricInt.from(columns);
  }

  /**
   * Applies the model method `get isTerminal`: whether the stream's output
   * goes to a terminal, as the host gives it (`false` if the host says
   * nothing). Reading it is fine on a closed stream.
   *
   * @returns {FabricBoolean} The answer.
   */
  ['_model_get isTerminal']() {
    return (this.#sink.isTerminal === true)
      ? FabricBoolean.TRUE
      : FabricBoolean.FALSE;
  }

  /**
   * Applies the model method `close`: closes the stream, after which a
   * write to it is an error. Closing a closed stream does nothing.
   *
   * @returns {null} `void`.
   */
  _model_close() {
    this.close();
    return null;
  }

  /**
   * Applies the model method `printStr`: writes a string's content to the
   * stream, as it is, with nothing added; in a style, if the keyword
   * argument `style` asks for one ({@link PrintTextStyle.fromOptions}).
   *
   * @param {BaseFabricValue} string The string, a `string` value.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments (see `_prot_keywordArgs()`), or `null` for none.
   * @returns {null} `void`.
   * @throws {FlanRuntimeError} Thrown if the argument is not a string or
   *   has an unpaired surrogate, if the style is not as described, or if the
   *   stream is closed.
   */
  _model_printStr(string, keywords = null) {
    BaseFabricValue.mustBeValue(string);
    this.#checkOpen();

    if (string.typeName !== 'string') {
      throw FlanRuntimeError.methodArgClass(
        'printStr', 1, 'String', string.className);
    }

    const text = /** @type {FabricString} */ (string).value;

    if (!FabricOutputStream.#isWellFormed(text)) {
      throw FlanRuntimeError.cannotPrintUnpairedSurrogate();
    }

    const style = ((keywords === null) || (keywords.size === 0))
      ? null
      : PrintTextStyle.fromOptions(new FabricRecord([...keywords]), 'keyword');

    this.#sink.printStr(text, style);

    return null;
  }

  /**
   * Applies the model method `writeBytes`: writes bytes to the stream, as
   * they are, with nothing added and in no style. Where the print sink has
   * no way to take bytes, they go to it as text, which they must then be:
   * UTF-8.
   *
   * @param {BaseFabricValue} blob The bytes, a `blob` value.
   * @returns {null} `void`.
   * @throws {FlanRuntimeError} Thrown if the argument is not a `blob`,
   *   or if the stream is closed.
   */
  _model_writeBytes(blob) {
    BaseFabricValue.mustBeValue(blob);

    // A program's value, so checked: what it is is not known by construction.
    if (!(blob instanceof FabricBlob)) {
      throw FlanRuntimeError.methodArgClass(
        'writeBytes', 1, 'Blob', blob.className);
    }

    this.#checkOpen();

    const bytes = blob.value;

    if (typeof this.#sink.writeBytes === 'function') {
      this.#sink.writeBytes(bytes);
    } else {
      this.#sink.printStr(Utf8.decode(bytes, this.name), null);
    }

    return null;
  }

  /**
   * Checks that the stream is open.
   *
   * @throws {FlanRuntimeError} Thrown if it is closed.
   */
  #checkOpen() {
    if (this.closed) {
      throw FlanRuntimeError.streamClosed(this.name, false);
    }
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
    this._prot_keywordArgs('printStr', ['style']);
    Object.freeze(this);
  }
}
