import {
  BaseFabricValue, FabricBlob, FabricBoolean, FabricClass, FabricInt,
  FabricObject, FabricRecord
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { PrintTextStyle } from '@this/std-print';
import { Utf8 } from '@this/util';

import { OutputStreamState } from '#p/OutputStreamState';

/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/data-model').FabricString} FabricString */
/** @typedef {import('@this/std-print').PrintFormat} PrintFormat */
/** @typedef {import('#p/OutputStreamState').PrintSink} PrintSink */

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
 *
 * Its print sink and closed state live in a shared {@link OutputStreamState},
 * so that a stream remade in another vat via {@link #remake} writes through
 * the same sink and shares closed state with the original.
 */
export class FabricOutputStream extends FabricObject {
  /** @type {OutputStreamState} The stream's shared mutable state. */
  #state;

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The stream's `iota`.
   * @param {PrintSink|OutputStreamState} sink Where the output goes, or a
   *   shared {@link OutputStreamState} (internal).
   */
  constructor(iota, sink) {
    super(iota);

    this.#state = (sink instanceof OutputStreamState)
      ? sink
      : new OutputStreamState(sink);
  }

  //
  // Instance members
  //

  /**
   * @returns {boolean} Whether the stream is closed: by the program (or the
   * host, at the end of a program), or by whatever made its sink, which
   * says so through the sink's `closed`.
   */
  get closed() {
    return this.#state.closed;
  }

  /**
   * @returns {PrintSink} Where what the stream prints goes: shared with every
   * stream made again from this one in another vat (see {@link #remake}).
   */
  get sink() {
    return this.#state.sink;
  }

  /**
   * Closes the stream, as the host does at the end of a program, which is
   * what the model method `close` does too. Closing a closed stream does
   * nothing.
   */
  close() {
    this.#state.close();
  }

  /**
   * Internal: for `VatSides` only. Makes another output stream sharing this
   * one's underlying {@link OutputStreamState} (its print sink and closed
   * state), with a new `iota`.
   *
   * @param {FabricIota} iota The new stream's `iota`.
   * @returns {FabricOutputStream} The remade stream.
   */
  remake(iota) {
    return new FabricOutputStream(iota, this.#state);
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
    this.#state.sink.printValue(value, format);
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
    const sink    = this.#state.sink;
    const columns = sink.columns;

    return ((columns === undefined) || (columns === null)
        || !(sink.isTerminal === true))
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
    return (this.#state.sink.isTerminal === true)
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

    this.#state.sink.printStr(text, style);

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
    const sink  = this.#state.sink;

    if (typeof sink.writeBytes === 'function') {
      sink.writeBytes(bytes);
    } else {
      sink.printStr(Utf8.decode(bytes, this.name), null);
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
   * Internal: for `@this/std-builtins` only. Makes a shared stream state over
   * a print sink, so that multiple vats built from one import resolution share
   * the same sink and closed state.
   *
   * @param {PrintSink} sink Where the output goes.
   * @returns {OutputStreamState} The shared state.
   */
  static makeState(sink) {
    return new OutputStreamState(sink);
  }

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
