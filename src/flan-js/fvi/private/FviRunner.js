import {
  CommandLinePrelude, Exit, HostGrants, WriteFormat
} from '@this/cli-common';
import {
  FabricFunction, FabricRecord, JsValueUtil
} from '@this/data-model';
import { FlanError, FlanRuntimeError, ProblemCatalog } from '@this/error';
import { StandardImports, Vat, VatMaker } from '@this/flan-exec';
import { SystemFlan } from '@this/flan-system';
import { FabricError, FabricOutputStream } from '@this/std-core';

import { CommandLine } from '#p/CommandLine';
import { ReadFormat } from '#p/ReadFormat';
import { RunOutput } from '#p/RunOutput';
import { Source } from '#p/Source';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/std-core').FabricForwarder} FabricForwarder */
/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/**
 * @typedef {ReturnType<import('@this/flan-exec').VatMaker['make']>} VatHandle
 * The host side of a vat.
 */
/** @typedef {import('#p/Options').Options} Options */
/** @typedef {import('@this/cli-common').StandardStreams} StandardStreams */

/**
 * One run of `fvi`, for `Fvi.run()`. An instance is the state of one run:
 * {@link FviRunner.fromArgs} makes one from the command line, and {@link
 * #run} runs `fvi`'s top level, the system program `fviMain` (system Flan's
 * `programs/fviMain.flan`), in a vat of its own; {@link #finish} writes what
 * is held and closes the output.
 *
 * What stays here is what comes before the system program and around it:
 * the command line (to the options record the program takes as data), and the
 * grant: what the user's program is granted, which the system program passes
 * on, and the system program's own capabilities. Of those,
 * `noteCurrentSourceFile`, which it gives each source's name before reading
 * it, is this class's own, and `RunOutput` does the work of the others:
 * `openResultFile`, which opens the result file, once the program has checked
 * the user's program, `setStreamDefaults`, and `endPartialLine`. An error
 * which ends the system program's vat itself (one past a limit of the
 * implementation, met in reading) is reported here, by `fvi`'s message rules,
 * after the name of the source being read.
 */
export class FviRunner {
  /** @type {object} The I/O environment. */
  #io;

  /** @type {RunOutput} The output of the run. */
  #output;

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
   * @param {RunOutput} output The output of the run.
   * @param {VatHandle} system The system program's vat, initialized.
   * @param {FabricForwarder} face The system program's face.
   * @param {{ name: ?string }} current The name of the source last noted.
   */
  constructor(io, output, system, face, current) {
    this.#io      = io;
    this.#output  = output;
    this.#system  = system;
    this.#face    = face;
    this.#current = current;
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
    this.#output.finish();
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
      const status = this.#system.exitStatusElseNull();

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
   * being read, if one is, by `fvi`'s message rules (system Flan's
   * `fviErrors`, `inputErrorLine()`). None has a location in the system
   * program. With status `2` before the result file is open, while the user's
   * program is being checked, and `1` after that.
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
    const message = (ending instanceof FlanRuntimeError)
      ? ending.catalogMessage
      : ending.message;
    const line    = ((problem === null) || (name === null))
      ? message
      : SystemFlan.call(FviRunner.#ERRORS_MODULE, 'inputErrorLine',
        [problem, name]);

    this.#output.endPartialLine();
    this.#io.write(2, `${line}\n`);
    throw new Exit(this.#output.isOpen ? 1 : 2);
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
   * @param {StandardStreams} streams The run's writes to stdout and stderr,
   *   over the I/O environment (see `Fvi.run()`), which the run does its I/O
   *   through as `streams.io`.
   * @param {number} outputBufferSize How much output text, in UTF-16 code
   *   units, to hold before writing it.
   * @returns {FviRunner} The run.
   * @throws {Exit} Thrown to end the run: with status 0 after `--help` or
   *   `--version`, and with status 2 for a usage error.
   */
  static fromArgs(args, streams, outputBufferSize) {
    const io      = streams.io;
    const options = CommandLine.parse(args, io);

    // We make the arguments after the expression into values first; one
    // that does not parse is a usage error.
    const argValues = CommandLine.argValues(options, io);

    // The run's own vat is made from this import resolution: its grant is
    // what the user's program is granted, and, beside it, `vats`, which the
    // system program makes the user's program's vat with. Stdin is the byte
    // source `fvi`'s reading and the user's program share, and it and the
    // files the run's `fileSystem` opens write the output held before each
    // read.
    const output = new RunOutput(streams, outputBufferSize);
    const flush  = () => output.flush();
    const stdout = output.streamFor(1);
    const stderr = output.streamFor(2);
    const vat    = new Vat(StandardImports.of({
      stdout:     stdout.sink,
      stderr:     stderr.sink,
      stdin:      HostGrants.stdinOf(io, flush),
      fileSystem: HostGrants.fileOpenerOf(io, flush),
      vats:       VatMaker.STANDARD,
      terminal:   io.terminal ?? null,
      debugger:   true,
      args:       argValues,
      argv:       io.argv,
      env:        io.env ?? {}
    }));

    const iotas   = /** @type {IotaFactory} */
      (vat.globalEnvironment.iotaFactory);
    const current = { name: /** @type {?string} */ (null) };

    /**
     * Makes one of the system program's own capabilities, a function.
     *
     * @param {string} name Its name, in the grant too.
     * @param {number} count How many arguments it takes.
     * @param {(...args: Array<*>) => (?BaseFabricValue|void)} func What it
     *   does. A result of nothing is `void`.
     * @returns {[string, FabricFunction]} The entry of the grant.
     */
    const hostFunction = (name, count, func) => [name,
      new FabricFunction(iotas.makeIota(name), count,
        (...funcArgs) => func(...funcArgs) ?? null)];

    const system = SystemFlan.makeProgram(FviRunner.#MAIN_PROGRAM, iotas);
    const face   = /** @type {FabricForwarder} */ (system.init([
      new FabricRecord([
        ...vat.grant.entries(),
        ['options', FviRunner.#optionsOf(options)],
        hostFunction('openResultFile', 3, (path, append, notTerminal) =>
          new FabricOutputStream(iotas.makeIota('resultFile'),
            output.openResultFile(
              path.value, append.value, notTerminal.value))),
        hostFunction('setStreamDefaults', 2, (forStdout, forStderr) => {
          stdout.setDefaults(forStdout);
          stderr.setDefaults(forStderr);
        }),
        hostFunction('noteCurrentSourceFile', 1, (name) => {
          current.name = name.value;
        }),
        hostFunction('endPartialLine', 0, () => output.endPartialLine())
      ])
    ], null));

    return new FviRunner(io, output, system, face, current);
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
   * Gets the system program's options, its data: the user's program (its
   * text, the path its spans name, and, for one given on the command line,
   * the command-line prelude), the name the value read is bound under
   * (none with `--no-read`), the read format, the sources, and how and where
   * the results are written.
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
    const split = readFormat.separator;

    return JsValueUtil.toFabric({
      program: {
        text:    expression,
        path:    loadFrom ?? FviRunner.#PROGRAM_LABEL,
        prelude: (loadFrom === null) ? CommandLinePrelude.TEXT : undefined
      },
      itemName:   Symbol.for(CommandLine.ITEM_VARIABLE),
      noRead,
      readFormat: {
        formatName:
          Symbol.for(ReadFormat.dataFormatNameOf(readFormat.format)),
        toEnd:      readFormat.wholeFile,
        split:      (split === null)
          ? undefined
          : Symbol.for(ReadFormat.dataFormatNameOf(split))
      },
      output: {
        append: options.appendOutput,
        option: options.appendOutput ? 'append-to' : 'write-to',
        path:   options.outputPath
      },
      writeFormat:       FviRunner.#writeFormatOf(options.writeFormat),
      incrementalWrites: Symbol.for(options.incrementalWrites.mode),
      tty:               options.tty.options,
      sources:           sources.map((source) => (source.hasText
        ? { name: source.name, text: source.text }
        : { name: source.name, path: source.path }))
    });
  }

  /**
   * Gets a write format as the system program takes it.
   *
   * @param {WriteFormat} writeFormat The write format.
   * @returns {{ formatName: symbol, print: object }} The name of the data
   *   format, and the keyword arguments of its `write()` which the option
   *   gives.
   */
  static #writeFormatOf(writeFormat) {
    const { format, indent, indented, prefixed } = writeFormat;

    return {
      formatName: Symbol.for(format),
      print:      {
        indent:   indent ?? undefined,
        layout:   (format === WriteFormat.FVJ1)
          ? undefined
          : Symbol.for(indented ? 'indented' : 'compact'),
        prefixed: prefixed ? true : undefined
      }
    };
  }

  static {
    Object.freeze(this);
  }
}
