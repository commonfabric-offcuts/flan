import { CommandLinePrelude, Exit, HostGrants } from '@this/cli-common';
import {
  FabricArray, FabricDataFormats, FabricError, FabricFileSystem,
  FabricFunction, FabricOutputStream, FabricRecord, FabricString, FlanError,
  FlanRuntimeError, PrintFormat, ProblemCatalog, SystemFlan, Vat, VatMaker
} from '@this/flan';

import { CommandLine } from '#p/CommandLine';
import { ReadFormat } from '#p/ReadFormat';
import { ResultsSink } from '#p/ResultsSink';
import { RunEnvironment } from '#p/RunEnvironment';
import { Source } from '#p/Source';

/** @typedef {import('@this/flan').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/flan').FabricForwarder} FabricForwarder */
/** @typedef {import('@this/flan').IotaFactory} IotaFactory */
/**
 * @typedef {ReturnType<import('@this/flan').VatMaker['make']>} VatHandle
 * The host side of a vat.
 */
/** @typedef {import('#p/Options').Options} Options */

/**
 * One run of `fvi`, for `Fvi.run()`. An instance is the state of one run:
 * {@link FviRunner.fromArgs} makes one from the command line, and {@link
 * #run} runs `fvi`'s top level, the system program `fviMain` (system Flan's
 * `programs/fviMain.flan`), in a vat of its own; {@link #finish} writes what
 * is held and closes the output.
 *
 * What stays here is what comes before the system program and around it:
 * the command line (to the options record the program takes as data), the
 * tty and the rendering of the results (`ResultsSink`), and the grant: what
 * the user's program is granted, which the system program passes on, and
 * the system program's own capabilities, `openResultFile` (which opens the
 * results' output, once the program has checked the user's program) and
 * `noteCurrentSourceFile` (which it gives each source's name before reading
 * it). An
 * error which ends the system program's vat itself (one past a limit of the
 * implementation, met in reading) is reported here, by `fvi`'s message
 * rules, after the name of the source being read.
 */
export class FviRunner {
  /** @type {object} The I/O environment. */
  #io;

  /** @type {ResultsSink} Where the results go. */
  #results;

  /** @type {RunEnvironment} The environment of the run. */
  #runEnv;

  /** @type {VatHandle} The system program's vat. */
  #system;

  /** @type {FabricForwarder} The system program's face. */
  #face;

  /** @type {{ name: ?string }} The name of the source last noted. */
  #current;

  /**
   * Constructs an instance. Use {@link FviRunner.fromArgs}, which makes
   * one.
   *
   * @param {object} io The I/O environment.
   * @param {ResultsSink} results Where the results go.
   * @param {RunEnvironment} runEnv The environment of the run.
   * @param {VatHandle} system The system program's vat, initialized.
   * @param {FabricForwarder} face The system program's face.
   * @param {{ name: ?string }} current The name of the source last noted.
   */
  constructor(io, results, runEnv, system, face, current) {
    this.#io       = io;
    this.#results  = results;
    this.#runEnv   = runEnv;
    this.#system   = system;
    this.#face     = face;
    this.#current  = current;
  }

  //
  // Instance members
  //

  /**
   * Ends the run, however it ended: ends the system program's vat (and so
   * the user's program's, which it made), writes the results held, and
   * closes the output.
   */
  finish() {
    this.#system.end();
    this.#runEnv.finish();
    this.#results.finish();
  }

  /**
   * Runs the system program, exiting by throwing {@link Exit} with the
   * status it gives with its `exit`.
   *
   * @returns {number} The exit status, when the run gets to its natural end.
   */
  run() {
    try {
      this.#face.forward(FviRunner.#RUN_METHOD, [], FviRunner.#NO_KEYWORDS);
      return 0;
    } catch (e) {
      const status = this.#system.exitStatusElseNull()
        ?? this.#runEnv.exitStatusOf(e);

      if (status !== null) {
        throw new Exit(status);
      } else if (e instanceof FlanError) {
        this.#reportEnding(e);
      }

      throw e;
    }
  }

  /**
   * Reports an error which ended the system program's vat itself, and exits:
   * one which is no catalogued problem by its message; a syntax error
   * (located already) as it is; and any other after the name of the source
   * being read, by `fvi`'s message rules (system Flan's `fviErrors`,
   * `inputErrorLine()`). With status `1` while reading, and `2` before any
   * source is read (as for an error in parsing the user's program).
   *
   * @param {FlanError} error The error the call of the vat raised.
   * @returns {never} Never returns.
   * @throws {Exit} Always.
   */
  #reportEnding(error) {
    const ending  = FviRunner.#causeOf(error);
    const value   = (ending instanceof FlanRuntimeError) ? ending.value : null;
    const problem = (value instanceof FabricError) ? value.problem : null;
    const name    = this.#current.name;
    const line    = ((problem === null) || (name === null))
      ? ending.message
      : SystemFlan.call(FviRunner.#ERRORS_MODULE, 'inputErrorLine',
        [problem, name]);

    this.#io.write(2, `${line}\n`);
    throw new Exit((name === null) ? 2 : 1);
  }

  //
  // Static members
  //

  /**
   * @type {string} What an error in a program given on the command line is
   * located in, where a program from a file has its path.
   */
  static #PROGRAM_LABEL = 'program';

  /** @type {string} The system program `fvi` runs. */
  static #MAIN_PROGRAM = 'fviMain';

  /** @type {string} The system Flan module of `fvi`'s message rules. */
  static #ERRORS_MODULE = 'fviErrors';

  /** @type {string} The method of a face which runs it. */
  static #RUN_METHOD = 'run';

  /** @type {ReadonlyMap<string, BaseFabricValue>} No keyword arguments. */
  static #NO_KEYWORDS = new Map();

  /** @type {string} The problem of a call of a vat which has ended. */
  static #VAT_ENDED = 'VatEnded';

  /**
   * Makes the run a command line asks for, settling everything that comes
   * before the system program: writes the usage for `--help` or the
   * version for `--version`, to stdout; and otherwise parses the options
   * (reading the files they name), makes the arguments after the expression
   * into values, makes the grant, and makes and initializes the system
   * program's vat with it.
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
    // that does not parse is a usage error. They are the user's program's
    // grant's `args`, beside `argv` and `env`.
    const runArgs = RunEnvironment.runArgsOf(
      io, CommandLine.argValues(options, io));

    // The run's own vat is made from this import resolution: its grant is
    // what the user's program is granted, and, beside it, `vats`, which the
    // system program makes the user's program's vat with. The streams print
    // through the run's output, once it is open (and straight to stdout or
    // stderr before then: the system program's messages about the user's
    // program come before it is opened). Stdin is the byte source `fvi`'s
    // reading and the user's program share, and it and the files the run's
    // `fileSystem` opens write the output held before each read.
    /** @type {?ResultsSink} */
    let   results  = null;
    const flushing = FviRunner.#flushingIo(io, () => results?.flush());
    const stdin    = HostGrants.stdinOf(flushing);
    const imports  = RunEnvironment.importsOf(
      () => (results?.isOpen ? results.output : null), io, runArgs, {
        stdin,
        fileSystem: HostGrants.fileOpenerOf(flushing),
        vats:       VatMaker.STANDARD
      });

    results = new ResultsSink(io, options, outputBufferSize, stdin);

    const runResults = results;
    const vat        = new Vat(imports);
    const grant      = vat.grant;
    const iotas      = /** @type {IotaFactory} */
      (vat.globalEnvironment.iotaFactory);
    const current    = { name: /** @type {?string} */ (null) };

    // The system program's own capabilities, beside the user's program's
    // grant, which it passes on: `openResultFile`, which opens the results'
    // output (once, when the user's program has been checked) and gives
    // what the user's program's vat is initialized with besides;
    // `noteCurrentSourceFile`, which is given each source's name before it is
    // read, and remembers it; and
    // `inputFiles`, the file system it opens the input files with (the
    // run's, or a read-only one where the host grants none).
    const openResultFile = new FabricFunction(
      iotas.makeSystemIota('openResultFile'), 0,
      () => FviRunner.#openResultFile(runResults, grant, iotas));
    const noteCurrentSourceFile = new FabricFunction(
      iotas.makeSystemIota('noteCurrentSourceFile'), 1,
      (/** @type {BaseFabricValue} */ name) => {
        current.name = /** @type {FabricString} */ (name).value;
        return null;
      });
    const inputFiles = grant.getElseNull('fileSystem')
      ?? new FabricFileSystem(iotas.makeSystemIota('inputFiles'), iotas,
        Object.freeze({
          openSource: flushing.openSource,
          openOutput: () => {
            throw FlanRuntimeError.cannotOpenFile();
          }
        }));

    const system = SystemFlan.makeProgram(FviRunner.#MAIN_PROGRAM, iotas);
    const face   = /** @type {FabricForwarder} */ (system.init([
      new FabricRecord([
        ...grant.entries(),
        ['options', FviRunner.#optionsOf(options)],
        ['openResultFile', openResultFile],
        ['noteCurrentSourceFile', noteCurrentSourceFile],
        ['inputFiles', inputFiles]
      ])
    ], null));

    return new FviRunner(
      io, results, RunEnvironment.of(vat), system, face, current);
  }

  /**
   * Gets the error to report for one a call of the system program's vat
   * raised: for the `VatEnded` error, the carrier of its cause (an `Error`
   * of the problem the vat ended with), and otherwise the error itself.
   *
   * @param {FlanError} error The error.
   * @returns {FlanError} The error to report.
   */
  static #causeOf(error) {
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
   * Opens the results' output, for the system program's `openResultFile()`:
   * resolves how the results are printed and written, by what the output
   * is, and gives what the user's program's vat is initialized with besides
   * its grant: the results stream (`results`), the format the results are
   * written in (`format`: the data format the options name, but
   * `debugState` for `debug`, so that objects' state shows), and the
   * options they are written with (`print`: the options record, but its
   * `format`).
   *
   * An output which cannot be opened, or a palette which names `border`
   * with no width to draw it at, is a usage error, which this reports, as
   * `ResultsSink#open()` does, giving nothing; the system program then
   * exits with status `2`.
   *
   * @param {ResultsSink} results Where the results go.
   * @param {FabricRecord} grant The run's vat's grant.
   * @param {IotaFactory} iotas The run's vat's identities.
   * @returns {?FabricRecord} `{ results, format, print }`, or `null`
   *   (`void`) for a usage error, which has been reported.
   */
  static #openResultFile(results, grant, iotas) {
    let record;

    try {
      record = results.open();
    } catch (e) {
      if (e instanceof Exit) {
        return null;
      }

      throw e;
    }

    const stream = new FabricOutputStream(
      iotas.makeSystemIota('results'), results);
    const name   = PrintFormat.fromOptions(record, null, 'print').format;
    const format = (name === PrintFormat.DEBUG)
      ? grant.getElseNull('debugState')
      : FabricDataFormats.forNameElseNull(name);
    const print  = new FabricRecord(
      [...record.entries()].filter(([key]) => (key !== 'format')));

    return new FabricRecord([
      ['results', stream],
      ['format', /** @type {*} */ (format)],
      ['print', print]
    ]);
  }

  /**
   * Gets the system program's options, its data: the user's program (its
   * text, the path its spans name, and, for one given on the command line,
   * the command-line prelude), the name the value read is bound under
   * (none with `--no-read`), the read format, and the sources.
   *
   * @param {Options} options The run's options.
   * @returns {BaseFabricValue} The options record.
   */
  static #optionsOf(options) {
    const { expression, loadFrom, noRead, readFormat } = options;
    const paths   = (options.readFrom.length === 0)
      ? [Source.STDIN_PATH]
      : options.readFrom;
    /** @type {Array<Source>} */
    let   sources;

    if (noRead) {
      sources = [];
    } else if (options.values !== null) {
      sources = options.values.map((text, i) => Source.forValue(i + 1, text));
    } else {
      sources =
        paths.map((path) => Source.forPath(path, readFormat.wholeFile));
    }
    const split   = readFormat.separator;
    const record  = SystemFlan.toFabric({
      program: {
        text:    expression,
        path:    loadFrom ?? FviRunner.#PROGRAM_LABEL,
        prelude: (loadFrom === null) ? CommandLinePrelude.TEXT : undefined
      },
      item:       Symbol.for(RunEnvironment.ITEM_VARIABLE),
      noRead,
      readFormat: {
        format: Symbol.for(ReadFormat.dataFormatNameOf(readFormat.format)),
        toEnd:  readFormat.wholeFile,
        split:  (split === null)
          ? undefined
          : Symbol.for(ReadFormat.dataFormatNameOf(split))
      }
    });

    return new FabricRecord([
      ...(/** @type {FabricRecord} */ (record).entries()),
      ['sources', new FabricArray(sources.map((source) => SystemFlan.toFabric(
        source.hasText
          ? { name: source.name, text: source.text }
          : { name: source.name, path: source.path })))]
    ]);
  }

  static {
    Object.freeze(this);
  }
}
