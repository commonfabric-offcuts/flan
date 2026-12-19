import { FlanArgError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/std-print').PrintFormat} PrintFormat */
/** @typedef {import('@this/std-print').PrintTextStyle} PrintTextStyle */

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
 * The mutable state of an output stream, held apart from `FabricOutputStream`
 * so that every stream remade in another vat for the same underlying stream
 * (see `VatSides`) shares one print sink and one closed state.
 */
export class OutputStreamState {
  /** @type {PrintSink} Where the output goes. */
  #sink;

  /** @type {boolean} Whether the program has closed the stream. */
  #closed = false;

  /**
   * Constructs an instance.
   *
   * @param {PrintSink} sink Where the output goes.
   */
  constructor(sink) {
    if ((typeof sink?.printStr !== 'function')
        || (typeof sink?.printValue !== 'function')) {
      throw FlanArgError.mustBe('sink', 'PrintSink');
    }

    this.#sink = sink;
  }

  /**
   * @returns {boolean} Whether the stream is closed: by the program (or the
   * host, at the end of a program), or by whatever made its sink, which
   * says so through the sink's `closed`.
   */
  get closed() {
    return this.#closed || (this.#sink.closed === true);
  }

  /** @returns {PrintSink} Where the stream's output goes. */
  get sink() {
    return this.#sink;
  }

  /**
   * Closes the stream, as the host does at the end of a program. Closing a
   * closed stream does nothing.
   */
  close() {
    if (!this.closed) {
      this.#closed = true;
      this.#sink.close?.();
    }
  }

  static {
    Object.freeze(this);
  }
}
