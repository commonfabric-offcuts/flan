import { OutputBuffer, PartialLine, StreamStyles } from '@this/cli-common';
import { FlanInternalError, FlanRuntimeError } from '@this/error';
import { PrintFormat, ValuePrinter } from '@this/std-print';
import { Utf8 } from '@this/util';

import { CommandLine } from '#p/CommandLine';
import { Destination } from '#p/Destination';
import { ResultsOutput } from '#p/ResultsOutput';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/cli-common').StandardStreams} StandardStreams */
/** @typedef {import('@this/data-model').FabricRecord} FabricRecord */
/** @typedef {import('@this/std-print').PrintTextStyle} PrintTextStyle */
/** @typedef {import('#p/Options').Options} Options */

/**
 * Where a run of `fvi` writes its results, as a host facility: the print
 * sink of the result file. The result file is an ordinary output stream
 * (`FabricOutputStream`, of the class `OutputStream`) made over an instance,
 * as a host's `stdout` is made over its print sink, so that any vat can have
 * a stream bound to the one output; the results are written to it as a data
 * format's `write` writes to any stream, through its internal writing
 * interface (`FabricOutputStream#writeValue()`), which comes here.
 *
 * The output (stdout, or the file `--write-to` or `--append-to` names) is
 * opened only when asked ({@link #open}), so that a run which ends before
 * then, on a syntax error or an unbound variable, leaves that file as it was.
 * Opening it settles what depends on it: how the results are printed, which
 * {@link #open} gives as data, and the I/O environment the run's output is
 * written through ({@link #io}, {@link #output}). Nothing is written before
 * it is open.
 */
export class ResultFileSink {
  /** @type {StandardStreams} The run's writes to stdout and stderr. */
  #streams;

  /**
   * @type {object} The I/O environment, as the run does its I/O through it:
   * `streams.io`.
   */
  #io;

  /** @type {Options} The options. */
  #options;

  /**
   * @type {number} How much output text, in UTF-16 code units, to hold
   * before writing it.
   */
  #outputBufferSize;

  /**
   * @type {?object} Stdin, as the byte source the run shares with the
   * program (`HostGrants.stdinOf()`), or `null` if it cannot be opened.
   */
  #stdin;

  /** @type {?Destination} The output, once open. */
  #output = null;

  /**
   * @type {?OutputBuffer} The results not yet written to the output, once it
   * is open.
   */
  #buffer = null;

  /**
   * @type {?object} The I/O environment the run does its I/O through once
   * the output is open, with `write(1, ...)` writing to the output through
   * {@link #buffer}.
   */
  #bufferedIo = null;

  /** @type {?ResultsOutput} Where the run prints, once the output is open. */
  #results = null;

  /**
   * @type {boolean} Whether the output is treated as a terminal, once it is
   * open.
   */
  #isTerminal = false;

  /**
   * @type {PartialLine} Whether what the run has written to a terminal leaves
   * off partway through a line.
   */
  #partialLine;

  /**
   * @type {?PrintFormat} The format of the last value written here, or
   * `null` if none has been.
   */
  #lastFormat = null;

  /**
   * @type {?ValuePrinter} The printer for {@link #lastFormat}: one printer
   * prints every value written in one format, as a `ValuePrinter` is made to,
   * and in any format the same as that one (`PrintFormat#sameAs()`), as each
   * write of a data format makes its format anew.
   */
  #lastPrinter = null;

  /**
   * Constructs an instance, whose output is not yet open.
   *
   * @param {StandardStreams} streams The run's writes to stdout and stderr,
   *   over the I/O environment (see `Fvi.run()`).
   * @param {Options} options The options.
   * @param {number} outputBufferSize How much output text, in UTF-16 code
   *   units, to hold before writing it.
   * @param {?object} stdin Stdin, as the byte source the run shares with
   *   the program (`HostGrants.stdinOf()`), or `null` if it cannot be
   *   opened.
   */
  constructor(streams, options, outputBufferSize, stdin) {
    this.#streams          = streams;
    this.#io               = streams.io;
    this.#options          = options;
    this.#outputBufferSize = outputBufferSize;
    this.#stdin            = stdin;
    this.#partialLine      = new PartialLine(options.tty);
  }

  //
  // Instance members
  //

  /**
   * @returns {?number} The terminal's column count, if the output is treated
   * as a terminal and it reports one, or `null` if not: the print sink's
   * `columns`, which the result file gives as its own. The output must be
   * open.
   */
  get columns() {
    this.#openResults();

    return this.#isTerminal
      ? /** @type {Destination} */ (this.#output).columns
      : null;
  }

  /**
   * @returns {object} The I/O environment the run does its I/O through once
   * the output is open: the given one, with `write(1, ...)` writing to the
   * output (see `FviRunner`). The output must be open.
   */
  get io() {
    this.#openResults();

    return /** @type {object} */ (this.#bufferedIo);
  }

  /**
   * @returns {boolean} Whether the output is open (see {@link #open}).
   */
  get isOpen() {
    return this.#results !== null;
  }

  /**
   * @returns {boolean} Whether the output is treated as a terminal, by the
   * one determination of that (`TtyOptions#isTerminal()`): the print sink's
   * `isTerminal`, which the result file gives as its own. The output must
   * be open.
   */
  get isTerminal() {
    this.#openResults();

    return this.#isTerminal;
  }

  /**
   * @returns {ResultsOutput} Where the run prints: the results, and what a
   * program prints to the vat's streams. The output must be open.
   */
  get output() {
    return this.#openResults();
  }

  /**
   * Ends the line which what the run has written to a terminal leaves off
   * partway through, if it does, before an error message
   * (`PartialLine#end()`).
   */
  endPartialLine() {
    this.#partialLine.end();
  }

  /**
   * Ends the output, however the run ended: writes the results held, and
   * closes it. Does nothing if it was never opened.
   */
  finish() {
    if (this.#output === null) {
      return;
    }

    try {
      /** @type {OutputBuffer} */ (this.#buffer).flush();
    } finally {
      this.#output.close();
    }
  }

  /**
   * Writes the results held, if the output is open, so that whoever reads it
   * sees what came before; does nothing if it is not.
   */
  flush() {
    this.#buffer?.flush();
  }

  /**
   * Opens the output, and resolves how the results are printed by the
   * options (the write format, `--tty`, and `--incremental-writes`) and the
   * facts about the output (`Options#printOptions()`): the options record
   * which a data format's `write()` takes, its format included (`{ format,
   * ...options }`), as a program would hand it. An output that cannot be
   * opened, and the one thing the resolution can find wrong, a palette that
   * names `border` with no width to draw it at, are usage errors.
   *
   * @returns {FabricRecord} The options record.
   * @throws {import('@this/cli-common').Exit} Thrown, with status 2, for a
   *   usage error, which has been reported.
   */
  open() {
    if (this.#output !== null) {
      throw FlanInternalError.unexpectedState('results output opened twice');
    }

    const io                           = this.#io;
    const streams                      = this.#streams;
    const options                      = this.#options;
    const { outputPath, appendOutput } = options;
    const output = CommandLine.TOOL.openOptionFile(io,
      appendOutput ? 'append-to' : 'write-to', outputPath,
      () => Destination.open(streams, outputPath, appendOutput));

    // The terminal is asked for its background color at most once, for
    // whatever needs the answer: the results, wherever they go, and the
    // program's streams.
    const queryBackground = StreamStyles.backgroundQueryOf(io);
    const toStdout        = (outputPath === '-');
    const record          =
      ResultFileSink.#printOptionsOf(options, io, output, queryBackground);
    const streamStyles    =
      StreamStyles.forIo(options.tty, io, queryBackground);
    const buffer          = new OutputBuffer(
      (text) => output.write(text), this.#outputBufferSize);
    const bufferedIo      =
      ResultFileSink.#bufferedIoOf(io, buffer, output, this.#stdin);

    streams.holdBack(() => buffer.flush());

    this.#output     = output;
    this.#buffer     = buffer;
    this.#bufferedIo = bufferedIo;
    this.#isTerminal = options.tty.isTerminal({ isTTY: output.isTTY });
    this.#results    = new ResultsOutput(
      bufferedIo,
      {
        results: output.isTTY,
        stdout:  Boolean(io.isTTY),
        stderr:  Boolean(io.stderrIsTTY)
      },
      this.#partialLine, toStdout, streamStyles);

    return record;
  }

  /**
   * Writes a string's content as it is: the print sink's `printStr()`, for
   * the result file's `printStr()`, among the results.
   *
   * @param {string} text The text.
   * @param {?PrintTextStyle} style The style, or `null` for plain text.
   */
  printStr(text, style) {
    this.#openResults().printStr(ResultsOutput.RESULTS, text, style);
  }

  /**
   * Writes a value in a format, followed by a newline: the print sink's
   * `printValue()`, which a data format's `write()` to the result file
   * comes to. The `debug` format shows an object's state here
   * (`PrintFormat#withState()`), the host's own rendering being tooling.
   *
   * @param {BaseFabricValue} value The value.
   * @param {PrintFormat} format The format.
   * @throws {FlanRuntimeError} Thrown if the value cannot be written in the
   *   format.
   */
  printValue(value, format) {
    const results = this.#openResults();

    if (!this.#lastFormat?.sameAs(format)) {
      this.#lastPrinter = new ValuePrinter(format.withState());
      this.#lastFormat  = format;
    }

    results.printValue(ResultsOutput.RESULTS,
      /** @type {ValuePrinter} */ (this.#lastPrinter), value);
  }

  /**
   * Writes bytes as they are: the print sink's `writeBytes()`, for the
   * result file's `writeBytes()`, among the results.
   *
   * @param {Uint8Array} bytes The bytes.
   */
  writeBytes(bytes) {
    this.#openResults().writeBytes(ResultsOutput.RESULTS, bytes);
  }

  /**
   * Gets where the run prints, which exists once the output is open.
   *
   * @returns {ResultsOutput} Where the run prints.
   * @throws {FlanInternalError} Thrown if the output is not open.
   */
  #openResults() {
    const results = this.#results;

    if (results === null) {
      throw FlanInternalError.unexpectedState('results output not open');
    }

    return results;
  }

  //
  // Static members
  //

  /**
   * Makes the I/O environment that a run does its I/O through once the
   * output is open: the given one, with `write(1, ...)` writing to the
   * output, held in an {@link OutputBuffer} and written in batches. We flush
   * the held output before each read of an input, so that whoever reads the
   * output sees the results of all the input read so far, whether or not
   * more is on its way; and before writing anything to stderr, so that the
   * results before an error message come before it, which the given I/O
   * environment's writes do, as the run's `StandardStreams` holds the output
   * back. ({@link #finish} flushes it at the end, however the run ends.)
   *
   * The same goes for bytes, which a program writes with a stream's
   * `writeBytes()`: `writeBytes(1, ...)` writes them to the output, and
   * `writeBytesOutside()` to stdout or stderr themselves, each after the
   * output held. Where the host, or the output, has no way to write bytes,
   * they go as text, which they must then be: UTF-8.
   *
   * Stdin (`openSource('-')`) is the byte source the run shares with the
   * program, which writes the output held before each read itself, and
   * which closes for both once the run has read it.
   *
   * @param {object} io The I/O environment, whose writes write the output
   *   held first (`StandardStreams#io`).
   * @param {OutputBuffer} buffer The buffer for the output.
   * @param {Destination} output The output.
   * @param {?object} stdin Stdin, as the byte source the run shares with
   *   the program (`HostGrants.stdinOf()`), or `null` if it cannot be
   *   opened.
   * @returns {object} The buffered I/O environment.
   */
  static #bufferedIoOf(io, buffer, output, stdin) {
    const write = (fd, text) => {
      if (fd === 1) {
        buffer.write(text);
      } else {
        io.write(fd, text);
      }
    };

    const openSource = (path) => {
      if ((path === '-') && (stdin !== null)) {
        return stdin;
      }

      const input = io.openSource(path);

      return Object.freeze({
        read: (bytes) => {
          buffer.flush();
          return input.read(bytes);
        },
        close: () => input.close()
      });
    };

    // A write to stdout or stderr itself, whatever the output is: the
    // output held goes first, as before a write to stderr.
    const writeOutside = (fd, text) => io.write(fd, text);

    const writeBytes = (fd, bytes) => {
      if (fd !== 1) {
        writeBytesOutside(fd, bytes);
        return;
      }

      buffer.flush();

      if (!output.writeBytes(bytes)) {
        output.write(Utf8.decode(bytes));
      }
    };

    const writeBytesOutside = (fd, bytes) => {
      if (typeof io.writeBytes === 'function') {
        io.writeBytes(fd, bytes);
      } else {
        io.write(fd, Utf8.decode(bytes));
      }
    };

    return Object.freeze({
      ...io, write, writeOutside, writeBytes, writeBytesOutside, openSource
    });
  }

  /**
   * Resolves the options record for the results (see {@link #open}),
   * checking that it makes a printer exactly as the results are printed
   * (`PrintFormat.fromOptions()`, shown with state, and a `ValuePrinter`).
   * What it finds wrong is a usage error.
   *
   * @param {Options} options The options.
   * @param {object} io The I/O environment, for its environment variables.
   * @param {Destination} output The output.
   * @param {() => ?{ r: number, g: number, b: number }} queryBackground
   *   Asks the terminal for its background color, at most once
   *   (`StreamStyles.backgroundQueryOf()`).
   * @returns {FabricRecord} The options record.
   */
  static #printOptionsOf(options, io, output, queryBackground) {
    try {
      const record = options.printOptions({
        isTTY:   output.isTTY,
        columns: output.columns,
        env:     io.env ?? {},
        queryBackground
      });

      new ValuePrinter(
        PrintFormat.fromOptions(record, null, 'print').withState());

      return record;
    } catch (e) {
      if (e instanceof FlanRuntimeError) {
        return CommandLine.TOOL.usageError(io, `--tty: ${e.message}`);
      }
      throw e;
    }
  }

  static {
    Object.freeze(this);
  }
}
