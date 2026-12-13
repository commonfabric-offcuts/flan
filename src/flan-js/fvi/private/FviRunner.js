import { CommandLinePrelude, Exit, HostGrants } from '@this/cli-common';
import {
  FabricBoolean, FabricDataFormats, FabricError, FabricFileSystem,
  FabricForwarder, FabricOutputStream, FabricRecord, FabricString,
  FabricSymbol, FlanError, FlanRuntime, FlanRuntimeError,
  PrintFormat, ProblemCatalog, SystemFlan, Vat, VatMaker
} from '@this/flan';

import { CommandLine } from '#p/CommandLine';
import { ReadFormat } from '#p/ReadFormat';
import { ResultsSink } from '#p/ResultsSink';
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
 * everything that comes before reading any input (the results stream's
 * output, the file named by `--write-to` or `--append-to`, opened included,
 * once every check of the command line has passed), {@link #run} reads the
 * input and writes the results to the results stream, and {@link #finish}
 * writes what is held and closes the output.
 *
 * The user's program runs in a vat of its own, made from it as a top-level
 * program (see the manual's page on `vats`), granted what the run's own vat
 * holds, and the results stream (`results`), the format the results are
 * written in (`format`), and the options they are written with (`print`):
 * its face's `run(it)` runs the program against a value read (or `run()`
 * against none), the program writing each result as it is made.
 *
 * The run's vat is the program's vat's controller, as a Flan program which
 * made it with `vats.make` would be: it initializes the vat with
 * `init(grant)`, which gives the face, as a forwarder, and calls the face's
 * `run` through it, each value read crossing into the program's vat as
 * values cross between vats. An error the program raises reaches the run
 * as an `Error` of the run's vat, made again from the program's, and the
 * program's vat's ending as the `VatEnded` error, whose cause is an `Error`
 * of the problem it ended with; the run reports either from its problem
 * and its stack's location.
 */
export class FviRunner {
  /**
   * @type {object} The I/O environment, with `write(1, ...)` writing to the
   * output (`ResultsSink#io`).
   */
  #io;

  /** @type {Options} The options. */
  #options;

  /** @type {FabricForwarder} The program's face, as the run's vat has it. */
  #face;

  /** @type {VatHandle} The vat the program runs in. */
  #program;

  /** @type {ResultsSink} Where the results go, its output open. */
  #results;

  /** @type {RunEnvironment} The environment of the run. */
  #runEnv;

  /**
   * @type {?BaseFabricValue} The run's `stdin`, as its vat holds it, or
   * `null` if there is none.
   */
  #stdin;

  /**
   * @type {BaseFabricValue} The `fileSystem` the run opens its input files
   * with: its vat's.
   */
  #fileSystem;

  /**
   * Constructs an instance, the state of one run, from what the command line
   * settles before any input is read. Use {@link FviRunner.fromArgs}, which
   * makes one.
   *
   * @param {Options} options The options.
   * @param {VatHandle} program The vat the program runs in, initialized.
   * @param {FabricForwarder} face The program's face, as the run's vat has
   *   it.
   * @param {ResultsSink} results Where the results go, its output open.
   * @param {RunEnvironment} runEnv The environment of the run.
   * @param {FabricRecord} grant The run's vat's grant, whose `stdin` the run
   *   reads its input from stdin through.
   * @param {BaseFabricValue} fileSystem The `fileSystem` the run opens its
   *   input files with.
   */
  constructor(options, program, face, results, runEnv, grant, fileSystem) {
    this.#io         = results.io;
    this.#options    = options;
    this.#face       = face;
    this.#program    = program;
    this.#results    = results;
    this.#runEnv     = runEnv;
    this.#stdin      = grant.getElseNull(FviRunner.#STDIN_NAME);
    this.#fileSystem = fileSystem;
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
    this.#results.finish();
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

    for (const source of sources) {
      try {
        for (const value of this.#valuesOf(source, readFormat)) {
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
   * Reads the values of a source, as the read format says, with the data
   * format of that name's `read` (or `parse`), as a program would read
   * them (see `core:dataFormats`): a `--read-value` source's text with
   * `parse(text, path: <name>)`; and stdin, through the run's `stdin`, or a
   * file, through `fileSystem.openRead(path)`, with `read(stream, toEnd:
   * true)` for the `whole-file` variant (`read(stream)` for `flan-code`),
   * and otherwise `read(stream)` (with `split:` for a `string` split
   * variant) until it gives `void`. Each value is produced as soon as it is
   * read. Stdin, which the program shares, is closed once read to its end,
   * so a later `-` is the error of a read of a closed stream; a file is
   * closed once read.
   *
   * @param {Source} source The source.
   * @param {ReadFormat} readFormat The read format.
   * @yields {BaseFabricValue} The values.
   */
  *#valuesOf(source, readFormat) {
    const call   = FlanRuntime.callMethod;
    const format = ReadFormat.dataFormatFor(readFormat.format);

    if (source.hasText) {
      yield /** @type {BaseFabricValue} */ (call(format, 'parse',
        [new FabricString(source.text)],
        new Map([['path', new FabricString(source.name)]])));
      return;
    }

    const isStdin = (source.path === Source.STDIN_PATH);
    const stream  = isStdin
      ? this.#stdin
      : call(this.#fileSystem, 'openRead', [new FabricString(source.path)]);

    if (stream === null) {
      throw FlanRuntimeError.cannotOpenFile();
    }

    if (readFormat.wholeFile) {
      const keywords = (readFormat.format === ReadFormat.FLAN_CODE)
        ? null
        : FviRunner.#TO_END;
      const value    = /** @type {BaseFabricValue} */ (
        call(format, 'read', [stream], keywords));

      // Read to its end: closed (stdin for the program too) before the
      // program runs against it.
      call(stream, 'close');
      yield value;
      return;
    }

    const separator = readFormat.separator;
    const keywords  = (separator === null)
      ? null
      : new Map([['split', new FabricSymbol(
        ReadFormat.dataFormatNameOf(separator))]]);

    for (;;) {
      const value = call(format, 'read', [stream], keywords);

      if (value === null) {
        break;
      }

      yield value;
    }

    // Read to its end: closed, stdin for the program too.
    call(stream, 'close');
  }

  /**
   * Runs the program against a value read (or against none, with
   * `--no-read`): its face's `run(it)` (or `run()`), the program writing
   * each result to the results stream as it is made, interleaved with what
   * it writes itself. Reports a runtime error, which ends the run with
   * status 1. A call of `exit.break(...)` ends the run at once, with the
   * status it gives.
   *
   * @param {?BaseFabricValue} item The value read, which the program's `it`
   *   is bound to, or `null` with `--no-read`.
   * @param {?string} sourceName The name of the value's source, for errors,
   *   or `null` if there is no source.
   */
  #writeResults(item, sourceName) {
    try {
      this.#face.forward(FviRunner.#RUN_METHOD,
        (item === null) ? [] : [item], FviRunner.#NO_KEYWORDS);
    } catch (e) {
      const status = this.#program.exitStatusElseNull()
        ?? this.#runEnv.exitStatusOf(e);

      if (status !== null) {
        throw new Exit(status);
      } else if (e instanceof FlanError) {
        this.#io.write(2,
          `${this.#formatRunError(FviRunner.#reportedOf(e), sourceName)}\n`);
        throw new Exit(1);
      }
      throw e;
    }
  }

  /**
   * Formats an error from evaluating the program, or from writing its
   * results, for stderr, by `fvi`'s message rules (system Flan's
   * `fviErrors`, `runErrorLine()`): the input's source, if there is one,
   * then where in the program the error arose, by its stack's first frame,
   * and its message, with no `fvi:` (which is for what is not the program's
   * own doing). An error which is no `Error` (an internal error) is given
   * by its message.
   *
   * @param {FlanError} error The error.
   * @param {?string} source Description of the input source, or `null` if
   *   there is none (with `--no-read`).
   * @returns {string} The message line.
   */
  #formatRunError(error, source) {
    const value = (error instanceof FlanRuntimeError) ? error.value : null;

    if (!(value instanceof FabricError)) {
      return (source === null)
        ? error.message
        : `${source}: ${error.message}`;
    }

    /** @type {Array<*>} */
    const args = [value, FviRunner.#programOf(this.#options)];

    if (source !== null) {
      args.push(source);
    }

    return SystemFlan.call(FviRunner.#ERRORS_MODULE, 'runErrorLine', args);
  }


  //
  // Static members
  //

  /**
   * @type {string} What an error in a program given on the command line is
   * located in, where a program from a file has its path.
   */
  static #PROGRAM_LABEL = 'program';

  /** @type {string} The data format a program is parsed with. */
  static #FLAN_CODE = 'flanCode';

  /** @type {string} The form of program `fvi` runs. */
  static #TOP_LEVEL_FORM = 'topLevel';

  /** @type {string} The name of the results stream's `iota`. */
  static #RESULTS_NAME = 'results';

  /** @type {string} The system Flan module of `fvi`'s message rules. */
  static #ERRORS_MODULE = 'fviErrors';

  /** @type {string} The name of the run's grant's standard input. */
  static #STDIN_NAME = 'stdin';

  /** @type {string} The name of the run's grant's file system. */
  static #FILE_SYSTEM_NAME = 'fileSystem';

  /**
   * @type {ReadonlyMap<string, BaseFabricValue>} The keyword arguments of a
   * `read` of the whole rest of the input.
   */
  static #TO_END = new Map([['toEnd', FabricBoolean.TRUE]]);

  /** @type {string} The method of the program's face which runs it. */
  static #RUN_METHOD = 'run';

  /** @type {ReadonlyMap<string, BaseFabricValue>} No keyword arguments. */
  static #NO_KEYWORDS = new Map();

  /** @type {string} The problem of a call of a vat which has ended. */
  static #VAT_ENDED = 'VatEnded';

  /**
   * Makes the run a command line asks for, settling everything that comes
   * before reading any input: writes the usage for `--help` or the version
   * for `--version`, to stdout; and otherwise parses the options (reading the
   * files they name), parses the statements and checks the variables they
   * mention, makes the arguments after the expression into values, and then
   * opens the output and, by what it is, resolves how the results are
   * printed and decides whether they are written whole or as they are made
   * (`ResultsSink#open()`).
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
    // that does not parse is a usage error. They are the vat's grant's
    // `args`, beside `argv` and `env`.
    const runArgs = RunEnvironment.runArgsOf(
      io, CommandLine.argValues(options, io));

    // The run's own vat is made from this import resolution, and grants the
    // program's vat what it holds. Its streams print through the run's
    // output, which does not exist until the results' output is open, so
    // their print sinks reach it through `results` when they print. The
    // program's `stdin` is stdin, which `fvi` shares with it, reading its
    // input through it where it reads stdin, and closing it once that is
    // done.
    // `fvi` reads its input through those, with `core:dataFormats`' readers,
    // as a program would: stdin through `stdin`, and a file through
    // `fileSystem.openRead()`, each of which writes the output held before
    // each read.
    /** @type {?ResultsSink} */
    let   results  = null;
    const flushing =
      FviRunner.#flushingIo(io, () => results?.flush());
    const stdin    = HostGrants.stdinOf(flushing);
    const imports  = RunEnvironment.importsOf(
      () => /** @type {ResultsSink} */ (results).output, io, runArgs, {
        stdin,
        fileSystem: HostGrants.fileOpenerOf(flushing)
      });

    results = new ResultsSink(io, options, outputBufferSize, stdin);

    // The program is parsed as `core:dataFormats`' `flanCode.parse()` parses
    // a top-level program (as a Flan `fvi` will): with the item `it` (none
    // with `--no-read`); with the path its errors and spans are located in
    // (`program`, for one given on the command line, which has no path of
    // its own, as an input's are in its source); and, for a program given on
    // the command line (not one loaded with `--load-from`), with the
    // command-line prelude, as text, whose imports come before its own.
    /** @type {Array<[string, BaseFabricValue]>} */
    const keywords = [
      ['form', new FabricSymbol(FviRunner.#TOP_LEVEL_FORM)],
      ['path',
        new FabricString(options.loadFrom ?? FviRunner.#PROGRAM_LABEL)]
    ];

    if (!options.noRead) {
      keywords.push(['item', new FabricSymbol(RunEnvironment.ITEM_VARIABLE)]);
    }

    if (options.loadFrom === null) {
      keywords.push(['prelude', new FabricString(CommandLinePrelude.TEXT)]);
    }

    let program;

    try {
      program = /** @type {*} */ (FlanRuntime.callMethod(
        /** @type {BaseFabricValue} */ (
          FabricDataFormats.forNameElseNull(FviRunner.#FLAN_CODE)),
        'parse', [new FabricString(options.expression)],
        new Map(keywords)));
    } catch (e) {
      if (e instanceof FlanError) {
        // A syntax error in the program has a location to cite, and so no
        // `fvi:`.
        CommandLine.TOOL.locatedError(io, e.message);
      }
      throw e;
    }

    // The program imports what it uses, binds `it` to each value read, as
    // its parameter (or not at all with `--no-read`), and takes the run's
    // grant through the names it uses free. Every variable the program
    // mentions must be one of those, which we check before reading any
    // input.
    const vat     = new Vat(imports);
    const grant   = vat.grant;
    const unbound =
      RunEnvironment.unboundOf(program, options.noRead, grant.keys());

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

    // Every check of the command line has now been made; open the results'
    // output, which gives the options record the results are written with,
    // and make the results stream over it, in the run's vat. The stream's
    // `iota` is system-made, so takes none of the numbers a program's
    // `iota`s have.
    const record = results.open();
    const stream = new FabricOutputStream(
      /** @type {IotaFactory} */ (vat.globalEnvironment.iotaFactory)
        .makeSystemIota(FviRunner.#RESULTS_NAME),
      results);

    // A top-level program's initialization runs none of its code: it binds
    // the names the program uses free to the members of the grant, which
    // is every capability the run's vat holds, under the same names; and
    // it takes the results stream, the format, and the write options.
    const face = programVat.init(
      [FviRunner.#programGrantOf(grant, stream, record)], null);

    // The run reads its input files through its vat's `fileSystem`; where
    // the host can open files only to read (and so grants none), through
    // one of its own, which opens them so.
    const iotas      = /** @type {IotaFactory} */
      (vat.globalEnvironment.iotaFactory);
    const fileSystem = grant.getElseNull(FviRunner.#FILE_SYSTEM_NAME)
      ?? new FabricFileSystem(iotas.makeSystemIota(FviRunner.#FILE_SYSTEM_NAME),
        iotas, Object.freeze({
          openSource: flushing.openSource,
          openOutput: () => {
            throw FlanRuntimeError.cannotOpenFile();
          }
        }));

    return new FviRunner(options, programVat,
      /** @type {FabricForwarder} */ (face), results, RunEnvironment.of(vat),
      grant, fileSystem);
  }

  /**
   * Gets what the program's vat is granted: every member of the run's vat's
   * grant, and the results stream (`results`), the format the results are
   * written in (`format`: the data format the options name, but
   * `debugState` for `debug`, so that objects' state shows), and the options
   * they are written with (`print`: the options record, but its `format`).
   *
   * @param {FabricRecord} grant The run's vat's grant.
   * @param {FabricOutputStream} stream The results stream.
   * @param {FabricRecord} record The options record the results stream's
   *   opening gave (`{ format, ...options }`).
   * @returns {FabricRecord} The grant.
   */
  static #programGrantOf(grant, stream, record) {
    const name   = PrintFormat.fromOptions(record, null, 'print').format;
    const format = (name === PrintFormat.DEBUG)
      ? grant.getElseNull('debugState')
      : FabricDataFormats.forNameElseNull(name);
    const print  = new FabricRecord(
      [...record.entries()].filter(([key]) => (key !== 'format')));

    return new FabricRecord([
      ...grant.entries(),
      ['results', stream],
      ['format', /** @type {*} */ (format)],
      ['print', print]
    ]);
  }

  /**
   * Gets the error to report for one a call of the program's vat raised: for
   * the `VatEnded` error, the carrier of its cause (an `Error` of the
   * problem the vat ended with), and otherwise the error itself.
   *
   * @param {FlanError} error The error.
   * @returns {FlanError} The error to report.
   */
  static #reportedOf(error) {
    const value = (error instanceof FlanRuntimeError) ? error.value : null;

    if (!(value instanceof FabricError) || (value.cause === null)) {
      return error;
    }

    const name = ProblemCatalog.nameOfTag(value.problem.tag.string);

    return (name === FviRunner.#VAT_ENDED) ? value.cause.carrier : error;
  }

  /**
   * Gets the I/O environment stdin and the files a run reads are opened
   * through, as the byte sources `fvi` and the program share: the given one,
   * but whose sources write the output held before each read (once the
   * output exists), so that whoever reads the output sees what came before.
   *
   * @param {object} io The I/O environment.
   * @param {() => void} flush Function that writes the output held, if
   *   there is an output.
   * @returns {object} The I/O environment for `stdin` and `fileSystem`.
   */
  static #flushingIo(io, flush) {
    return Object.freeze({
      stdinIsTTY: io.stdinIsTTY,
      openOutput: (typeof io.openOutput === 'function')
        ? (/** @type {string} */ path, /** @type {boolean} */ append) =>
          io.openOutput(path, append)
        : undefined,
      openSource: (/** @type {string} */ path) => {
        const source = io.openSource(path);

        return Object.freeze({
          read: (/** @type {Uint8Array} */ bytes) => {
            flush();
            return source.read(bytes);
          },
          close: () => source.close?.()
        });
      }
    });
  }

  /**
   * Formats an error in opening or reading the input for stderr, by `fvi`'s
   * message rules (system Flan's `fviErrors`, `inputErrorLine()`), from its
   * problem: a syntax error's message, located in the input already; a
   * file which cannot be opened after `fvi:` and its path; and anything
   * else after the source's name. An error which is no catalogued problem
   * (an internal error) is given by its message, after the source's name.
   *
   * @param {FlanError} error The error.
   * @param {string} source Description of the input source.
   * @returns {string} The message line.
   */
  static #formatInputError(error, source) {
    const problem = FlanRuntime.problemOf(error);

    return (problem === null)
      ? `${source}: ${error.message}`
      : SystemFlan.call(
        FviRunner.#ERRORS_MODULE, 'inputErrorLine', [problem, source]);
  }

  /**
   * Gets the location of a span in the program, by `fvi`'s message rules
   * (system Flan's `fviErrors`, `programLocationOf()`), counted as a syntax
   * error's location is: `<path>:<line>:<column>-<endColumn>` for a span on
   * one line, `<path>:<line>:<column>-<endLine>:<endColumn>` for one which
   * crosses lines, the end being the span's last character; and
   * `<path>:<line>:<column>` for a span of one character, or with no length,
   * or length `0`.
   *
   * @param {Options} options The run's options, for the program's text and
   *   path.
   * @param {{ path?: string, start?: number, length?: number }} span The
   *   span.
   * @returns {?string} The location, or `null` if the span has none.
   */
  static #locationOf(options, span) {
    return SystemFlan.call(FviRunner.#ERRORS_MODULE, 'programLocationOf',
      [{ ...span }, FviRunner.#programOf(options)]) ?? null;
  }

  /**
   * Gets the record of the user's program `fvi`'s message rules take: its
   * `path` (`program` for one given on the command line) and its `text`.
   *
   * @param {Options} options The run's options.
   * @returns {{ path: string, text: string }} The record.
   */
  static #programOf(options) {
    const { expression, loadFrom } = options;

    return { path: loadFrom ?? FviRunner.#PROGRAM_LABEL, text: expression };
  }

  static {
    Object.freeze(this);
  }
}
