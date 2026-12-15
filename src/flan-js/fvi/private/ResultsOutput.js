import { ValueFormatter } from '@this/std-print';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/std-print').PrintTextStyle} PrintTextStyle */
/** @typedef {import('@this/std-print').PrintFormat} PrintFormat */
/** @typedef {import('@this/std-print').ValuePrinter} ValuePrinter */
/** @typedef {import('@this/cli-common').StreamStyles} StreamStyles */

/**
 * Where a run of `fvi` prints: the results, and what a program prints to the
 * vat's streams, `stdout` and `stderr`, each in its place, so that everything
 * comes out in the order it was produced.
 */
export class ResultsOutput {
  /**
   * @type {object} The I/O environment, with `write(1, ...)` writing to the
   * output, and `writeOutside()` writing to stdout or stderr themselves.
   */
  #io;

  /**
   * @type {boolean} Whether the output is treated as a terminal, by the one
   * determination of that (`TtyOptions#isTerminal()`).
   */
  #isTerminal;

  /**
   * @type {boolean} Whether the results go to standard output (and not to a
   * file that `--write-to` or `--append-to` names), in which case what a
   * program prints to `stdout` goes among them.
   */
  #resultsToStdout;

  /**
   * @type {StreamStyles} The settings a program's `stdout` and `stderr` are
   * printed with where it gives none.
   */
  #streamStyles;

  /**
   * @type {boolean} Whether what has been written to the output of the
   * value being printed there ends a line (as it does when nothing has
   * been).
   */
  #lineEnded = true;

  /**
   * @type {(text: string) => void} Passes on a piece of the text of a value
   * printed to where the results go: writes it to the output, and notes
   * whether it ends a line. One function for the whole run, so that the
   * results' printer keeps one sink for it.
   */
  #passOn = (text) => {
    this.#io.write(1, text);
    this.#lineEnded = text.endsWith('\n');
  };

  /**
   * Constructs an instance.
   *
   * @param {object} io The I/O environment, with `write(1, ...)` writing to
   *   the output, and `writeOutside()` writing to stdout or stderr themselves.
   * @param {boolean} isTerminal Whether the output is treated as a
   *   terminal.
   * @param {boolean} resultsToStdout Whether the results go to standard
   *   output.
   * @param {StreamStyles} streamStyles The settings a program's `stdout` and
   *   `stderr` are printed with where it gives none.
   */
  constructor(io, isTerminal, resultsToStdout, streamStyles) {
    this.#io              = io;
    this.#isTerminal      = isTerminal;
    this.#resultsToStdout = resultsToStdout;
    this.#streamStyles    = streamStyles;
  }

  //
  // Instance members
  //

  /**
   * Gets the format a program's value is printed to one of its streams in:
   * the program's, with the stream's settings filled in where it gave none
   * (`StreamStyles#formatFor()`).
   *
   * @param {number} fd The stream: `1` for stdout, `2` for stderr.
   * @param {PrintFormat} format The program's format.
   * @returns {PrintFormat} The format to print in.
   */
  formatFor(fd, format) {
    return this.#streamStyles.formatFor(fd, format);
  }

  /**
   * Prints a string's content to a stream, as it is: a stream's
   * `printStr()`. It is plain text unless the program asked for a style,
   * which is the program's to ask for: the stream and the `--tty` option
   * have nothing to do with it.
   *
   * @param {number} target The stream, `stdout` (`1`) or `stderr` (`2`).
   * @param {string} text The text.
   * @param {?PrintTextStyle} style The style, or `null` for plain text.
   */
  printStr(target, text, style) {
    this.#print(target, ValueFormatter.printedStringOf(text, style));
  }

  /**
   * Prints a value to a place, by a printer, followed by a newline. This is
   * what a data format's `write()` comes to (the printer being the one for
   * the program's options) and what writes each result (the printer being
   * the run's printer for its results): the same call, so that a result is
   * written exactly as a program would print it with the options the run
   * resolved.
   *
   * How the text is written is the printer's to say, by its format's
   * `incrementalWrites` (`ValuePrinter#print()`): made whole and then
   * written, so that a value which cannot be written in the format writes
   * nothing; or written as it is made, in which case the text made before a
   * value was found not to be writable is written. The place has no say in
   * it. The one thing done for where the results go is this: if the value
   * cannot be written and the output is treated as a terminal, a newline is
   * written if the text written of the value did not end with one, so that
   * whatever is written there next, the error message included, starts on a
   * fresh line. The error goes on to the caller as it was thrown.
   *
   * @param {number} target The place (see {@link #isResults}).
   * @param {ValuePrinter} printer The printer.
   * @param {BaseFabricValue} value The value.
   */
  printValue(target, printer, value) {
    if (!this.#isResults(target)) {
      printer.print(value, (text) => this.#print(target, text));
      return;
    }

    this.#lineEnded = true;

    try {
      printer.print(value, this.#passOn);
    } catch (e) {
      if (!this.#lineEnded && this.#isTerminal) {
        this.#io.write(1, '\n');
      }

      throw e;
    }
  }

  /**
   * Writes bytes to a stream, as they are: a stream's `writeBytes()`. Bytes
   * for where the results go are written after the results held, in their
   * place among them; for `stdout` or `stderr` when that is elsewhere, the
   * results held are written first and the bytes go straight to their
   * stream.
   *
   * @param {number} target The stream, `stdout` (`1`) or `stderr` (`2`).
   * @param {Uint8Array} bytes The bytes.
   */
  writeBytes(target, bytes) {
    if (bytes.length === 0) {
      return;
    } else if (this.#isResults(target)) {
      this.#io.writeBytes(1, bytes);
    } else {
      this.#io.writeBytesOutside(target, bytes);
    }
  }

  /**
   * Indicates whether a place to print to is where the results go: it is
   * {@link ResultsOutput.RESULTS} itself, or `stdout` (`1`) when no
   * `--write-to` or `--append-to` names a file.
   *
   * @param {number} target The place: {@link ResultsOutput.RESULTS}, or one of
   *   the vat's streams, `stdout` (`1`) or `stderr` (`2`).
   * @returns {boolean} `true` iff it is.
   */
  #isResults(target) {
    return (target === ResultsOutput.RESULTS)
      || ((target === 1) && this.#resultsToStdout);
  }

  /**
   * Writes text to a place to print to. Text for where the results go is
   * written into the output's buffer, in its place among the results; for
   * `stdout` or `stderr` when that is elsewhere, the results held are
   * written first and the text goes straight to its stream, so that
   * everything comes out in the order it was produced.
   *
   * @param {number} target The place (see {@link #isResults}).
   * @param {string} text The text.
   */
  #print(target, text) {
    if (text === '') {
      // Nothing to write, and so nothing has been written.
      return;
    } else if (this.#isResults(target)) {
      this.#io.write(1, text);
    } else {
      this.#io.writeOutside(target, text);
    }
  }

  //
  // Static members
  //

  /**
   * @type {number} The place to print to which is where the results go
   * (the others being the vat's streams, `1` for `stdout` and `2` for
   * `stderr`): standard output, or the file which `--write-to` or
   * `--append-to` names.
   */
  static RESULTS = 0;

  static {
    Object.freeze(this);
  }
}
