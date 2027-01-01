import { FlanArgError } from '@this/error';
import { TextPassSink } from '@this/output';
import { AnsiPassSink } from '@this/std-tty';
import { StringUtil } from '@this/util';

import { PrintFormat } from '#x/PrintFormat';
import { ValueFormatter } from '#x/ValueFormatter';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/std-tty').AnsiRenderer} AnsiRenderer */

/**
 * The printing of values in one `PrintFormat`: what a stream's `write()` does
 * once its options are converted to a format. An instance is made from the
 * format, whose style and width it checks and turns into a renderer
 * (`ValueFormatter.rendererFor()`), once; it then prints any number of values
 * ({@link #print}), each either made whole and then written ({@link #textOf})
 * or written a piece at a time as it is made ({@link #writeTo}), as the
 * format's `incrementalWrites` says. The two ways make the same text.
 *
 * This is the one path by which a value becomes printed text: a stream's
 * print sink prints with it, and so does a host which writes values of its
 * own in a format, as `fvi` writes its results.
 */
export class ValuePrinter {
  /** @type {PrintFormat} The format. */
  #format;

  /**
   * @type {?AnsiRenderer} The renderer for the format's style and width, or
   * `null` if it has neither, in which case the text is the format's plain
   * text, not laid out.
   */
  #renderer;

  /**
   * @type {?TextPassSink} The sink for plain text written as it is made, and
   * the function it writes to: made for the first such value, and used for
   * every one written to that function.
   */
  #plainSink = null;

  /** @type {?(text: string) => void} What {@link #plainSink} writes to. */
  #plainWrite = null;

  /**
   * Constructs an instance.
   *
   * @param {PrintFormat} format The format.
   * @throws {import('@this/error').FlanRuntimeError} Thrown if the
   *   format's style or width is not one to render by (see
   *   `ValueFormatter.rendererFor()`).
   */
  constructor(format) {
    if (!(format instanceof PrintFormat)) {
      throw FlanArgError.mustBe('format', 'PrintFormat');
    }

    this.#format   = format;
    this.#renderer = ValueFormatter.rendererFor(format);
  }

  /** @returns {PrintFormat} The format. */
  get format() {
    return this.#format;
  }

  /**
   * Prints a value to a function, followed by a newline, in the way the
   * format says: with `incrementalWrites`, a piece at a time as the text is
   * made ({@link #writeTo}); without, the text made whole and then written
   * ({@link #textOf}) in a single call to `write`, so that a value which
   * cannot be written in the format writes nothing, and one which can is
   * written as one unit.
   *
   * The single call is part of the contract (see "Whole writes" in
   * `docs/development/implementation-notes.md`): it is not to be split into
   * several calls, even to avoid holding or joining the whole text, which is
   * the accepted price. Only a text as long as a string can be, which the
   * newline cannot be appended to, goes out as two calls, the text and then
   * the newline.
   *
   * @param {BaseFabricValue} value The value.
   * @param {(text: string) => void} write Function which takes the text, a
   *   piece at a time, in order.
   * @throws {import('@this/error').FlanRuntimeError} Thrown if the value
   *   cannot be written in the format.
   */
  print(value, write) {
    if (typeof write !== 'function') {
      throw FlanArgError.mustBe('write', 'function');
    } else if (this.#format.incrementalWrites) {
      this.writeTo(value, write);
      return;
    }

    const text = this.textOf(value);

    if (text.length < StringUtil.MAX_LENGTH) {
      write(`${text}\n`);
    } else {
      // A text as long as a string can be, which the line end cannot be
      // added to, goes apart from it.
      write(text);
      write('\n');
    }
  }

  /**
   * Converts a value to its printed text, whole, before the newline which
   * ends a printed value: the plain text of the format, or, for a format
   * with a style or a width, the value's rendering (styled if there is a
   * style, and laid out to the width if there is one). A value which cannot
   * be written in the format yields none of it.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {string} The text.
   * @throws {import('@this/error').FlanRuntimeError} Thrown if the value
   *   cannot be written in the format.
   */
  textOf(value) {
    const format   = this.#format;
    const renderer = this.#renderer;

    return (renderer === null)
      ? ValueFormatter.textOf(value, format)
      : renderer.render(ValueFormatter.spansOf(value, format));
  }

  /**
   * Writes a value's printed text and then a newline to a function, a piece
   * at a time as the text is made (in batches, rendered a line at a time for
   * a format with a style or a width), so that the whole of a long text is
   * never held. The pieces together are {@link #textOf}'s text and a
   * newline. If the value cannot be written, what was made of its text
   * before that was found is written, and then the error is thrown.
   *
   * @param {BaseFabricValue} value The value.
   * @param {(text: string) => void} write Function which takes each piece,
   *   in order.
   * @throws {import('@this/error').FlanRuntimeError} Thrown if the value
   *   cannot be written in the format.
   */
  writeTo(value, write) {
    if (typeof write !== 'function') {
      throw FlanArgError.mustBe('write', 'function');
    }

    const format   = this.#format;
    const renderer = this.#renderer;

    if (renderer === null) {
      // Plain text which is not laid out: every value shares one sink.
      if (this.#plainWrite !== write) {
        this.#plainSink  = new TextPassSink(write);
        this.#plainWrite = write;
      }

      const sink = /** @type {TextPassSink} */ (this.#plainSink);

      try {
        ValueFormatter.writeTo(sink, value, format);
        // The newline goes with the last of the text.
        sink.newline('');
      } finally {
        sink.flush();
      }

      return;
    }

    // A rendering is of one value, its border and all, so each gets a sink
    // of its own.
    const sink = new AnsiPassSink(renderer, write);

    try {
      ValueFormatter.writeTo(sink, value, format);
    } catch (e) {
      sink.flush();
      throw e;
    }

    // The newline goes with the last of the text here, too.
    sink.end('\n');
  }

  static {
    Object.freeze(this);
  }
}
