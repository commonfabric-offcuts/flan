import { JsonStringifier } from '@this/codec-json';
import { PrintFormat } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { ValueFormatter } from '#x/ValueFormatter';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/**
 * A port for a `stream` value (see `FabricStream` and `Vat`) which writes
 * plain text to a function: what a program prints with `printStr()` as it
 * is, and each value printed with `printValue()` as its text in the format
 * asked for, made whole before any of it is written, and then a newline. A
 * `jsonc` value printed with the prefix has the mode line before it. This is
 * the port for a host with somewhere to put text and nothing more to decide;
 * `fvi` has its own, which shares its results' buffer and colors.
 */
export class TextStreamPort {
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
   * Writes text as it is.
   *
   * @param {string} text The text.
   */
  printStr(text) {
    this.#write(text);
  }

  /**
   * Writes a value in a format, followed by a newline.
   *
   * @param {BaseFabricValue} value The value.
   * @param {PrintFormat} format The format.
   */
  printValue(value, format) {
    const text = ValueFormatter.textOf(value, format);

    if ((format.format === PrintFormat.JSONC) && format.prefixed) {
      this.#write(`${JsonStringifier.JSONC_MODE_LINE}\n`);
    }

    this.#write(`${text}\n`);
  }

  static {
    Object.freeze(this);
  }
}
