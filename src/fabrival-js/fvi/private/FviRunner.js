import {
  FabrivalError, FabrivalRuntimeError, FabrivalSyntaxError, FlanParser,
  FlanRuntime, PrintFormat, ValuePrinter
} from '@this/fabrival';

import { CommandLine } from '#p/CommandLine';
import { Destination } from '#p/Destination';
import { Exit } from '#p/Exit';
import { InputReader } from '#p/InputReader';
import { OutputBuffer } from '#p/OutputBuffer';
import { ResultsOutput } from '#p/ResultsOutput';
import { RunEnvironment } from '#p/RunEnvironment';
import { Source } from '#p/Source';

/** @typedef {import('@this/fabrival').Environment} Environment */
/** @typedef {import('@this/fabrival').PreparedProgram} PreparedProgram */
/** @typedef {import('#p/Options').Options} Options */

/**
 * One run of `fvi`, for `Fvi.run()`. An instance is the state of one run:
 * {@link FviRunner.fromArgs} makes one from the command line, settling
 * everything that comes before reading any input (the output, the file named
 * by `--write-to` or `--append-to`, opened included), {@link #run} reads the
 * input and writes the results, and {@link #finish} writes what is held and
 * closes the output.
 */
export class FviRunner {
  /**
   * @type {object} The I/O environment, with `write(1, ...)` writing to the
   * output through {@link #buffer} (see {@link FviRunner.#bufferedIo}).
   */
  #io;

  /** @type {Destination} Where the results go. */
  #output;

  /** @type {OutputBuffer} The results not yet written to the output. */
  #buffer;

  /** @type {Options} The options. */
  #options;

  /**
   * @type {PreparedProgram} The program, ready to evaluate: the statements
   * to evaluate.
   */
  #program;

  /**
   * @type {ValuePrinter} What prints the results: the printer for the format
   * which the options and the facts about the output resolve to
   * (`Options#printOptions()`). It is a printer like the one a program's
   * `printValue()` call gets for its own options.
   */
  #printer;

  /** @type {RunEnvironment} The environment of the run. */
  #runEnv;

  /**
   * @type {ResultsOutput} Where the run prints: the results, and what a
   * program prints to the vat's streams.
   */
  #results;

  /**
   * Constructs an instance, the state of one run, from what the command line
   * settles before any input is read. Use {@link FviRunner.fromArgs}, which
   * makes one.
   *
   * @param {object} io The I/O environment, with `write(1, ...)` writing to
   *   the output through `buffer`.
   * @param {Destination} output Where the results go.
   * @param {OutputBuffer} buffer The results not yet written to the output.
   * @param {Options} options The options.
   * @param {PreparedProgram} program The program, ready to evaluate.
   * @param {ValuePrinter} printer What prints the results.
   * @param {RunEnvironment} runEnv The environment of the run.
   * @param {ResultsOutput} results Where the run prints.
   */
  constructor(io, output, buffer, options, program, printer, runEnv,
      results) {
    this.#io      = io;
    this.#output  = output;
    this.#buffer  = buffer;
    this.#options = options;
    this.#program = program;
    this.#printer = printer;
    this.#runEnv  = runEnv;
    this.#results = results;
  }

  //
  // Instance members
  //

  /**
   * Ends the run, however it ended: writes the results held, and closes the
   * output.
   */
  finish() {
    try {
      this.#buffer.flush();
    } finally {
      this.#output.close();
    }
  }

  /**
   * Runs the tool over its input, exiting by throwing {@link Exit}.
   *
   * @returns {number} The exit status, when the run gets to its natural end.
   */
  run() {
    const io      = this.#io;
    const options = this.#options;
    const runEnv  = this.#runEnv;

    // With `--no-read`, the list is evaluated exactly once.
    if (options.noRead) {
      this.#writeResults(runEnv.base, null);
      return 0;
    }

    // Sources to process. Each `--read-value` is exactly one value; each file
    // is a series (the `multi` variant) or exactly one value (`whole-file`).
    const readFormat = options.readFormat;
    const sources    = (options.values !== null)
      ? options.values.map((text, i) => Source.forValue(i + 1, text))
      : ((options.readFrom.length === 0) ? ['-'] : options.readFrom)
        .map((path) => Source.forPath(path, readFormat.wholeFile));

    for (const source of sources) {
      const text = InputReader.textOf(io, source);

      try {
        const values = InputReader.valuesOf(text, source, readFormat);

        for (const value of values) {
          this.#writeResults(runEnv.withItem(value), source.name);
        }
      } catch (e) {
        if (e instanceof FabrivalError) {
          io.write(2, `${FviRunner.#formatInputError(e, source.name)}\n`);
          throw new Exit(1);
        }
        throw e;
      }
    }

    return 0;
  }

  /**
   * Evaluates each expression in an environment, printing each result as it
   * is produced, to where the results go, by `ResultsOutput#printValue()`:
   * the call a program's `printValue()` comes to, with the results' printer.
   * Reports a runtime error, which ends the run with status 1.
   *
   * @param {Environment} env The environment: the standard global
   *   environment, with `globals` bound, and `it` bound to the value read
   *   (not with `--no-read`).
   * @param {?string} sourceName The name of the value's source, for errors,
   *   or `null` if there is no source.
   */
  #writeResults(env, sourceName) {
    const printer = this.#printer;

    try {
      // A declaration yields nothing, and an expression which produces no
      // value yields `null`: either way there is nothing to write.
      for (const result of this.#program.results(env)) {
        if (result !== null) {
          this.#results.printValue(ResultsOutput.RESULTS, printer, result);
        }
      }
    } catch (e) {
      if (e instanceof FabrivalError) {
        this.#io.write(2, `${this.#formatRunError(e, sourceName)}\n`);
        throw new Exit(1);
      }
      throw e;
    }
  }

  /**
   * Formats an error from evaluating the program, or from writing its
   * results, for stderr: the input's source, if there is one, and the
   * message, with no `fvi:` (which is for what is not the program's own
   * doing). A runtime error which carries the span of where in the program
   * it arose is located by the span's extent, as lines and columns of the
   * program's text, counted as a syntax error's location is.
   *
   * @param {FabrivalError} error The error.
   * @param {?string} source Description of the input source, or `null` if
   *   there is none (with `--no-read`).
   * @returns {string} The message line.
   */
  #formatRunError(error, source) {
    let message = error.message;

    if ((error instanceof FabrivalRuntimeError) && (error.span !== null)) {
      const location = FviRunner.#locationOf(this.#options, error.span);

      if (location !== null) {
        message = `${location}: ${error.catalogMessage}`;
      }
    }

    return (source === null) ? message : `${source}: ${message}`;
  }


  //
  // Static members
  //

  /**
   * @type {string} What an error in a program given on the command line is
   * located in, where a program from a file has its path.
   */
  static #PROGRAM_LABEL = 'program';

  /**
   * Makes the run a command line asks for, settling everything that comes
   * before reading any input: writes the usage for `--help` or the version
   * for `--version`, to stdout; and otherwise parses the options (reading the
   * files they name), parses the statements and checks the variables they
   * mention, makes the arguments after the expression into values, and then
   * opens the output and, by what it is, resolves how the results are
   * printed and decides whether they are written whole or as they are made.
   *
   * @param {Array<string>} args The arguments.
   * @param {object} io The I/O environment (see `Fvi.run()`).
   * @param {number} outputBufferSize How much output text, in UTF-16 code
   *   units, to hold before writing it.
   * @returns {FviRunner} The run.
   * @throws {Exit} Thrown to end the run: with status 0 after `--help` or
   *   `--version`, and with status 2 for a usage error.
   */
  static fromArgs(args, io, outputBufferSize) {
    const options = CommandLine.parse(args, io);
    let   program;

    try {
      // A program from the command line has no path, so its errors are
      // located in `program`, as an input's are in its source.
      program = FlanParser.parseProgram(
        options.expression, options.loadFrom ?? FviRunner.#PROGRAM_LABEL);
    } catch (e) {
      if (e instanceof FabrivalError) {
        // A syntax error in the program has a location to cite, and so no
        // `fvi:`.
        CommandLine.locatedError(io, e.message);
      }
      throw e;
    }

    // The whole run is one vat. The environment is its standard global
    // environment, in which we always bind `globals`, and bind `it` to
    // each value read, or not at all with `--no-read`. Every variable the
    // expressions mention must be one of those, which we check before
    // reading any input.
    //
    // The vat's streams print through the run's output, which does not exist
    // until the output is open, so their print sinks reach it through `late`.
    const late      = { results: /** @type {?ResultsOutput} */ (null) };
    const globalEnv = RunEnvironment.globalEnvironment(
      () => /** @type {ResultsOutput} */ (late.results));
    const unbound   =
      RunEnvironment.unboundOf(program, globalEnv, options.noRead);

    if (unbound !== null) {
      // An unbound variable is written somewhere in the program, which is
      // where its error is located; there is no `fvi:` for it.
      const location = (unbound.span === null)
        ? null
        : FviRunner.#locationOf(options, unbound.span);

      if (location === null) {
        CommandLine.usageError(io, unbound.message);
      } else {
        CommandLine.locatedError(io, `${location}: ${unbound.message}`);
      }
    }

    // We make the arguments after the expression into values before reading
    // any input; one that does not parse is a usage error.
    const runEnv = RunEnvironment.withGlobals(
      globalEnv, io, CommandLine.argValues(options, io));

    // Every check of the command line has now been made; open the output,
    // and settle what depends on it.
    const { outputPath, appendOutput } = options;
    const output = CommandLine.openOptionFile(io,
      appendOutput ? 'append-to' : 'write-to', outputPath,
      () => Destination.open(io, outputPath, appendOutput));

    const printer    = FviRunner.#printerFor(options, io, output);
    const isTerminal = options.tty.isTerminal({ isTTY: output.isTTY });
    const buffer     =
      new OutputBuffer((text) => output.write(text), outputBufferSize);

    const bufferedIo = FviRunner.#bufferedIo(io, buffer);
    const results    = new ResultsOutput(
      bufferedIo, isTerminal, (options.outputPath === '-'));

    late.results = results;

    // The program is translated once, here, for every input it runs over.
    return new FviRunner(bufferedIo, output, buffer, options,
      FlanRuntime.prepareProgram(program), printer, runEnv, results);
  }

  /**
   * Formats an error in the input's data for stderr: located in the input,
   * and so with no `fvi:`.
   *
   * @param {FabrivalError} error The error.
   * @param {string} source Description of the input source.
   * @returns {string} The message line.
   */
  static #formatInputError(error, source) {
    // A syntax error's message already carries its location, source
    // included.
    return (error instanceof FabrivalSyntaxError)
      ? error.message
      : `${source}: ${error.message}`;
  }

  /**
   * Makes the I/O environment that a run does its I/O through after the
   * command line is settled: the given one, with `write(1, ...)` writing to
   * the output, held in an {@link OutputBuffer} and written in batches. We
   * flush the held output before each read of an input, so that whoever
   * reads the output sees the results of all the input read so far, whether
   * or not more is on its way; and before writing anything to stderr, so
   * that the results before an error message come before it. ({@link
   * #finish} flushes it at the end, however the run ends.)
   *
   * @param {object} io The I/O environment.
   * @param {OutputBuffer} buffer The buffer for the output.
   * @returns {object} The buffered I/O environment.
   */
  static #bufferedIo(io, buffer) {
    const write = (fd, text) => {
      if (fd === 1) {
        buffer.write(text);
      } else {
        buffer.flush();
        io.write(fd, text);
      }
    };

    const openSource = (path) => {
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
    const writeOutside = (fd, text) => {
      buffer.flush();
      io.write(fd, text);
    };

    return Object.freeze({ ...io, write, writeOutside, openSource });
  }

  /**
   * Gets the location of a span in the program, counted as a syntax error's
   * location is: `<path>:<line>:<column>-<endColumn>` for a span on one line,
   * `<path>:<line>:<column>-<endLine>:<endColumn>` for one which crosses
   * lines, the end being the span's last character; and
   * `<path>:<line>:<column>` for a span of one character, or with no length,
   * or length `0`.
   *
   * @param {Options} options The run's options, for the program's text and
   *   path.
   * @param {{ path?: string, start?: number, length?: number }} span The
   *   span.
   * @returns {?string} The location, or `null` if the span is not in the
   *   program.
   */
  static #locationOf(options, span) {
    const { expression, loadFrom } = options;
    const path = loadFrom ?? FviRunner.#PROGRAM_LABEL;

    const startIndex = span.start ?? null;
    const length     = span.length ?? 0;

    // A span with no path is taken to be in the program, which is the only
    // source of the run's nodes; one with no start locates only the source.
    if ((span.path ?? path) !== path) {
      return null;
    } else if (startIndex === null) {
      return path;
    }

    const start = FviRunner.#positionOf(expression, startIndex);
    const where = `${path}:${start.line}:${start.column}`;

    if (length <= 1) {
      return where;
    }

    const end = FviRunner.#positionOf(expression, startIndex + length - 1);

    return (end.line === start.line)
      ? `${where}-${end.column}`
      : `${where}-${end.line}:${end.column}`;
  }

  /**
   * Gets the line and column of a character of a text, given by its index
   * in code points, counted as a syntax error's location is: lines and
   * columns from `1`, a line break being `\n`, `\r`, or `\r\n`.
   *
   * @param {string} text The text.
   * @param {number} index The character's index, in code points.
   * @returns {{ line: number, column: number }} The line and column.
   */
  static #positionOf(text, index) {
    let line   = 1;
    let column = 1;
    let count  = 0;
    let prev   = '';

    for (const char of text) {
      if (count === index) {
        break;
      }

      if ((char === '\n') && (prev === '\r')) {
        // The second of a `\r\n`, which with the first is one line break.
      } else if ((char === '\n') || (char === '\r')) {
        line++;
        column = 1;
      } else {
        column++;
      }

      prev = char;
      count++;
    }

    return { line, column };
  }

  /**
   * Makes the printer for the results: the one for the format which the
   * options (the write format, `--tty`, and `--incremental-writes`) and the
   * facts about the output resolve to. The resolution is
   * `Options#printOptions()`, which gives
   * the options record a program would hand to `printValue()` to print as
   * the results are printed; the record becomes a format and then a printer
   * exactly as a program's would (`PrintFormat.fromOptions()`, and a
   * `ValuePrinter`). The one thing this can find wrong is a palette that
   * names `border` with no width to draw it at, a usage error.
   *
   * @param {Options} options The options.
   * @param {object} io The I/O environment, for its environment variables.
   * @param {Destination} output The output.
   * @returns {ValuePrinter} The printer.
   */
  static #printerFor(options, io, output) {
    try {
      const record = options.printOptions({
        isTTY:           output.isTTY,
        columns:         output.columns,
        env:             io.env ?? {},
        queryBackground: () => output.queryBackground()
      });

      return new ValuePrinter(PrintFormat.fromOptions(record));
    } catch (e) {
      if (e instanceof FabrivalRuntimeError) {
        return CommandLine.usageError(io, `--tty: ${e.message}`);
      }
      throw e;
    }
  }

  static {
    Object.freeze(this);
  }
}
