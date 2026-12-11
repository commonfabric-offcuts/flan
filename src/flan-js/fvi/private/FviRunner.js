import {
  CommandLinePrelude, Exit, HostGrants, OutputBuffer, SpanLocations,
  StreamStyles
} from '@this/cli-common';
import {
  FabricRecord, FlanError, FlanRuntimeError, FlanSyntaxError, FlanParser,
  PrintFormat, Utf8, ValuePrinter, Vat, VatMaker
} from '@this/flan';

import { CommandLine } from '#p/CommandLine';
import { Destination } from '#p/Destination';
import { InputReader } from '#p/InputReader';
import { ResultsOutput } from '#p/ResultsOutput';
import { RunEnvironment } from '#p/RunEnvironment';
import { Source } from '#p/Source';

/** @typedef {import('@this/flan').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/flan').ImportSources} ImportSources */
/** @typedef {import('@this/flan').IotaFactory} IotaFactory */
/**
 * @typedef {ReturnType<import('@this/flan').VatMaker['make']>} VatHandle
 * The host side of the vat the program runs in.
 */
/** @typedef {import('#p/Options').Options} Options */

/**
 * One run of `fvi`, for `Fvi.run()`. An instance is the state of one run:
 * {@link FviRunner.fromArgs} makes one from the command line, settling
 * everything that comes before reading any input (the output, the file named
 * by `--write-to` or `--append-to`, opened included), {@link #run} reads the
 * input and writes the results, and {@link #finish} writes what is held and
 * closes the output.
 *
 * The user's program runs in a vat of its own, made from it as a top-level
 * program (see the manual's page on `vats`): its run function is a state
 * machine, so each value read starts a run (`run(it)`), which gives the
 * program's results one at a time, and `run()` the next, until it gives
 * none. The run's own vat holds what the program's vat is granted.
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

  /** @type {VatHandle} The vat the program runs in. */
  #program;

  /**
   * @type {ValuePrinter} What prints the results: the printer for the
   * format which the options and the facts about the output resolve to
   * (`Options#printOptions()`, like the one a program's `write()` call gets
   * for its own options).
   */
  #printer;

  /** @type {ResultsOutput} Where the run prints. */
  #results;

  /** @type {RunEnvironment} The environment of the run. */
  #runEnv;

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
   * @param {VatHandle} program The vat the program runs in, initialized.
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
    this.#results = results;
    this.#runEnv  = runEnv;
  }

  //
  // Instance members
  //

  /**
   * Ends the run, however it ended: writes the results held, and closes the
   * output.
   */
  finish() {
    this.#program.end();
    this.#runEnv.finish();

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

    // With `--no-read`, the program is run exactly once, against no value.
    if (options.noRead) {
      this.#writeResults(null, null);
      return 0;
    }

    // Sources to process. Each `--read-value` is exactly one value; each file
    // is a series (the `multi` variant) or exactly one value (`whole-file`).
    const readFormat = options.readFormat;
    const sources    = (options.values !== null)
      ? options.values.map((text, i) => Source.forValue(i + 1, text))
      : ((options.readFrom.length === 0) ? ['-'] : options.readFrom)
        .map((path) => Source.forPath(path, readFormat.wholeFile));

    // Stdin, once read as a source, is closed: a later `-` is an error there,
    // as a read of a closed stream is.
    let stdinClosed = false;

    for (const source of sources) {
      try {
        if (source.isStdin) {
          if (stdinClosed) {
            throw FlanRuntimeError.streamClosed(source.name, true);
          }

          stdinClosed = true;
        }

        const text   = InputReader.textOf(io, source);
        const values = InputReader.valuesOf(text, source, readFormat);

        for (const value of values) {
          this.#writeResults(value, source.name);
        }
      } catch (e) {
        if (e instanceof FlanError) {
          io.write(2, `${FviRunner.#formatInputError(e, source.name)}\n`);
          throw new Exit(1);
        }
        throw e;
      }
    }

    return 0;
  }

  /**
   * Runs the program against a value read (or against none, with
   * `--no-read`), printing each result it gives as it is produced, to where
   * the results go, by `ResultsOutput#printValue()`: the call a program's
   * data format `write()` comes to, with the results' printer. The run gives
   * them one at a time (`run(it)`, then `run()` for each next one), so each
   * is printed before the program goes on, interleaved with what the
   * program writes itself. Reports a runtime error, which ends the run with
   * status 1. A call of `exit.break(...)` ends the run at once, with the
   * status it gives.
   *
   * @param {?BaseFabricValue} item The value read, which the program's `it`
   *   is bound to, or `null` with `--no-read`.
   * @param {?string} sourceName The name of the value's source, for errors,
   *   or `null` if there is no source.
   */
  #writeResults(item, sourceName) {
    const program = this.#program;

    try {
      // An expression which produces `void` gives nothing, and a definition
      // or an assignment gives nothing either; `void` means the run is done.
      let result = program.runFromHost((item === null) ? [] : [item], null);

      while (result !== null) {
        this.#results.printValue(ResultsOutput.RESULTS, this.#printer, result);
        result = program.runFromHost([], null);
      }
    } catch (e) {
      const status = program.exitStatusElseNull()
        ?? this.#runEnv.exitStatusOf(e);

      if (status !== null) {
        throw new Exit(status);
      } else if (e instanceof FlanError) {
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
   * @param {FlanError} error The error.
   * @param {?string} source Description of the input source, or `null` if
   *   there is none (with `--no-read`).
   * @returns {string} The message line.
   */
  #formatRunError(error, source) {
    const { expression, loadFrom } = this.#options;
    const message                  = SpanLocations.messageOf(
      error, expression, loadFrom ?? FviRunner.#PROGRAM_LABEL);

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

    // We make the arguments after the expression into values first; one
    // that does not parse is a usage error. They are the vat's `cap:`'s
    // `args`, beside `argv` and `env`.
    const runArgs = RunEnvironment.runArgsOf(
      io, CommandLine.argValues(options, io));

    // The run's own vat is made from this import resolution, and grants the
    // program's vat what it holds. Its streams print through the run's
    // output, which does not exist until the output is open, so their print
    // sinks reach it through `late`. The program's `stdin` is stdin, unless
    // `fvi` reads its input from stdin, in which case it has ended.
    const late    = {
      results: /** @type {?ResultsOutput} */ (null),
      buffer:  /** @type {?OutputBuffer} */ (null)
    };
    const imports = RunEnvironment.importsOf(
      () => /** @type {ResultsOutput} */ (late.results), io, runArgs, {
        stdin: HostGrants.stdinOf(FviRunner.#readsStdin(options),
          FviRunner.#flushingIo(io, late)),
        fileSystem: HostGrants.fileOpenerOf(io)
      });

    // A program given on the command line (not one loaded with
    // `--load-from`) has the command-line prelude's imports, before its own.
    const prelude = (options.loadFrom === null)
      ? CommandLinePrelude.importsOf(imports)
      : [];
    let   program;

    try {
      // A program from the command line has no path, so its errors are
      // located in `program`, as an input's are in its source.
      program = FlanParser.parseTopLevelProgram(
        options.expression, options.loadFrom ?? FviRunner.#PROGRAM_LABEL,
        options.noRead ? null : RunEnvironment.ITEM_VARIABLE, prelude);
    } catch (e) {
      if (e instanceof FlanError) {
        // A syntax error in the program has a location to cite, and so no
        // `fvi:`.
        CommandLine.TOOL.locatedError(io, e.message);
      }
      throw e;
    }

    // The environment is the vat's global environment, which binds no
    // names: the program imports what it uses, and binds `it` to each value
    // read, as its parameter, or not at all with `--no-read`. Every variable
    // the program mentions must be one of those, which we check before
    // reading any input.
    const vat     = new Vat(imports);
    const unbound = RunEnvironment.unboundOf(program, options.noRead);

    if (unbound !== null) {
      // An unbound variable is written somewhere in the program, which is
      // where its error is located; there is no `fvi:` for it.
      const location = (unbound.span === null)
        ? null
        : FviRunner.#locationOf(options, unbound.span);

      if (location === null) {
        CommandLine.TOOL.usageError(io, unbound.message);
      } else {
        CommandLine.TOOL.locatedError(io, `${location}: ${unbound.message}`);
      }
    }

    // The program's vat is made here, once, for every input it runs over,
    // granted what the run's vat holds; the program is translated as it is
    // made, and an import of a source or a name which is not there is
    // located in the program, as an unbound variable is.
    let programVat;

    try {
      // A vat's global environment is of that vat, so has its factory.
      programVat = VatMaker.STANDARD.make(program,
        FviRunner.#grantsOf(vat, imports),
        /** @type {IotaFactory} */ (vat.globalEnvironment.iotaFactory), true);
    } catch (e) {
      if ((e instanceof FlanRuntimeError) && (e.span !== null)) {
        const location = FviRunner.#locationOf(options, e.span);

        if (location !== null) {
          CommandLine.TOOL.locatedError(io,
            `${location}: ${e.catalogMessage}`);
        }
      }
      throw e;
    }

    // A top-level program's initialization runs none of its code.
    programVat.initFromHost([], null);

    const runEnv = RunEnvironment.of(vat);

    // Every check of the command line has now been made; open the output,
    // and settle what depends on it.
    const { outputPath, appendOutput } = options;
    const output = CommandLine.TOOL.openOptionFile(io,
      appendOutput ? 'append-to' : 'write-to', outputPath,
      () => Destination.open(io, outputPath, appendOutput));

    // The terminal is asked for its background color at most once, for
    // whatever needs the answer: the results, when they go to stdout, and
    // the program's streams.
    const queryBackground = StreamStyles.backgroundQueryOf(io);
    const toStdout     = (options.outputPath === '-');
    const printer      = FviRunner.#printerFor(options, io, output,
      toStdout ? queryBackground : () => output.queryBackground());
    const streamStyles =
      StreamStyles.forIo(options.tty, io, queryBackground);
    const isTerminal   = options.tty.isTerminal({ isTTY: output.isTTY });
    const buffer       =
      new OutputBuffer((text) => output.write(text), outputBufferSize);

    const bufferedIo = FviRunner.#bufferedIo(io, buffer, output);
    const results    =
      new ResultsOutput(bufferedIo, isTerminal, toStdout, streamStyles);

    late.results = results;
    late.buffer  = buffer;

    return new FviRunner(bufferedIo, output, buffer, options,
      programVat, printer, runEnv, results);
  }

  /**
   * Gets the I/O environment the program's `stdin` is opened through: the
   * given one, but whose sources write the output held before each read
   * (once the output exists), as the run's own reads do, so that whoever
   * reads the output sees what came before.
   *
   * @param {object} io The I/O environment.
   * @param {{ buffer: ?OutputBuffer }} late Holds the output's buffer once
   *   it exists.
   * @returns {object} The I/O environment for `stdin`.
   */
  static #flushingIo(io, late) {
    return Object.freeze({
      stdinIsTTY: io.stdinIsTTY,
      openSource: (/** @type {string} */ path) => {
        const source = io.openSource(path);

        return Object.freeze({
          read: (/** @type {Uint8Array} */ bytes) => {
            late.buffer?.flush();
            return source.read(bytes);
          },
          close: () => source.close?.()
        });
      }
    });
  }

  /**
   * Gets what the program's vat is granted: every capability the run's vat
   * holds but its `iota` (a vat makes its own), under the same names.
   *
   * @param {Vat} vat The run's vat.
   * @param {ImportSources} imports Its import resolution.
   * @returns {FabricRecord} The grants, as `vats.make()`'s `cap:` takes
   *   them.
   */
  static #grantsOf(vat, imports) {
    /** @type {Array<[string, BaseFabricValue]>} */
    const entries = [];

    for (const name of Vat.capNamesOf(imports)) {
      const value = (name === 'iota') ? null : vat.capabilityElseNull(name);

      if (value !== null) {
        entries.push([name, value]);
      }
    }

    return new FabricRecord(entries);
  }

  /**
   * Tells whether the run reads its input from stdin (the program is never
   * loaded from there).
   *
   * @param {Options} options The options.
   * @returns {boolean} Whether it does.
   */
  static #readsStdin(options) {
    if (options.noRead || (options.values !== null)) {
      return false;
    }

    return (options.readFrom.length === 0) || options.readFrom.includes('-');
  }

  /**
   * Formats an error in the input's data for stderr: located in the input,
   * and so with no `fvi:`.
   *
   * @param {FlanError} error The error.
   * @param {string} source Description of the input source.
   * @returns {string} The message line.
   */
  static #formatInputError(error, source) {
    // A syntax error's message already carries its location, source
    // included.
    return (error instanceof FlanSyntaxError)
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
   * The same goes for bytes, which a program writes with a stream's
   * `writeBytes()`: `writeBytes(1, ...)` writes them to the output, and
   * `writeBytesOutside()` to stdout or stderr themselves, each after the
   * output held. Where the host, or the output, has no way to write bytes,
   * they go as text, which they must then be: UTF-8.
   *
   * @param {object} io The I/O environment.
   * @param {OutputBuffer} buffer The buffer for the output.
   * @param {Destination} output The output.
   * @returns {object} The buffered I/O environment.
   */
  static #bufferedIo(io, buffer, output) {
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
      buffer.flush();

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

    return SpanLocations.locationOf(
      expression, loadFrom ?? FviRunner.#PROGRAM_LABEL, span);
  }

  /**
   * Makes the printer for the results: the one for the format which the
   * options (the write format, `--tty`, and `--incremental-writes`) and the
   * facts about the output resolve to. The resolution is
   * `Options#printOptions()`, which gives the options record (less its
   * format) a program would hand to a data format's `write()` to print as
   * the results are printed; the record becomes a format and then a printer
   * exactly as a program's would (`PrintFormat.fromOptions()`, and a
   * `ValuePrinter`), but for one thing a program cannot ask for: the `debug`
   * format shows an object's state (`PrintFormat#withState()`), the host's
   * own rendering being tooling. The one thing this can find wrong is a
   * palette that names `border` with no width to draw it at, a usage error.
   *
   * @param {Options} options The options.
   * @param {object} io The I/O environment, for its environment variables.
   * @param {Destination} output The output.
   * @param {() => ?{ r: number, g: number, b: number }} queryBackground
   *   Asks the output's terminal for its background color.
   * @returns {ValuePrinter} The printer.
   */
  static #printerFor(options, io, output, queryBackground) {
    try {
      const record = options.printOptions({
        isTTY:   output.isTTY,
        columns: output.columns,
        env:     io.env ?? {},
        queryBackground
      });

      return new ValuePrinter(PrintFormat.fromOptions(record, null, 'print').withState());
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
