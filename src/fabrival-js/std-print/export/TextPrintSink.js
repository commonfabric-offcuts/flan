import { FabrivalArgumentError } from '@this/error';

import { ValueFormatter } from '#x/ValueFormatter';
import { ValuePrinter } from '#x/ValuePrinter';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/**
 * A print sink for an output stream (see `FabricOutputStream` and `Vat`)
 * which writes text to a function: what a program prints with `printStr()`
 * as it is (or in the style its options ask for), and each value printed
 * with `printValue()` as its text in the format asked for (plain, or styled
 * if the program's options ask for a style), made whole before any of it is
 * written, and then a newline. This is the print sink for a host with
 * somewhere to put text and nothing more to decide; `fvi` has its own, which
 * shares its results' buffer.
 */
export class TextPrintSink {
  /** @type {(text: string) => void} Where the text goes. */
  #write;

  /**
   * Constructs an instance.
   *
   * @param {(text: string) => void} write Function which takes the text, a
   *   piece at a time, in order.
   */
  constructor(write) {
    if (typeof write !== 'function') {
      throw FabrivalArgumentError.mustBe('write', 'function');
    }

    this.#write = write;
    Object.freeze(this);
  }

  /**
   * Writes text as it is, or in a style.
   *
   * @param {string} text The text.
   * @param {?import('#x/PrintTextStyle').PrintTextStyle} [style] The style,
   *   or `null` for plain text.
   */
  printStr(text, style = null) {
    this.#write(ValueFormatter.printedStringOf(text, style));
  }

  /**
   * Writes a value in a format, followed by a newline: whole, or as its
   * text is made, as the format's `incrementalWrites` says.
   *
   * @param {BaseFabricValue} value The value.
   * @param {import('#x/PrintFormat').PrintFormat} format The format.
   */
  printValue(value, format) {
    new ValuePrinter(format).print(value, this.#write);
  }

  static {
    Object.freeze(this);
  }
}
