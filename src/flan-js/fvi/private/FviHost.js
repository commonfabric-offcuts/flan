import { HostGrants } from '@this/cli-common';
import {
  FabricFunction, FabricRecord
} from '@this/data-model';
import { FlanError, FlanRuntimeError, ProblemCatalog } from '@this/error';
import { StandardImports, Vat, VatMaker } from '@this/flan-exec';
import { SystemFlan } from '@this/flan-system';
import { FabricError, FabricOutputStream } from '@this/std-core';

import { RunOutput } from '#p/RunOutput';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/cli-common').StandardStreams} StandardStreams */
/** @typedef {import('@this/std-core').FabricForwarder} FabricForwarder */
/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/**
 * @typedef {ReturnType<import('@this/flan-exec').VatMaker['make']>} VatHandle
 * The host side of a vat.
 */

/**
 * One run of `fvi`, for `Fvi.run()`: the host of the system program `fviMain`
 * (system Flan's `programs/fviMain.flan`), which is the rest of `fvi`. What a
 * host does is specified in system Flan's `README.md` ("What a host does for
 * `fviMain`"). `RunOutput` has the output's part of it, and this class the
 * rest: the grant, the run, and the reporting of an error which the program
 * cannot report itself.
 */
export class FviHost {
  /** @type {object} The I/O environment (see `Fvi.run()`). */
  #io;

  /** @type {Array<string>} The program's `argv`. */
  #argv;

  /** @type {StandardStreams} The run's writes to stdout and stderr. */
  #streams;

  /** @type {RunOutput} The output of the run. */
  #output;

  /** @type {?Vat} The host's own vat, once it is made. */
  #vat = null;

  /** @type {?VatHandle} The system program's vat, once it is made. */
  #system = null;

  /**
   * @type {{ subject: string, status: number }} What `noteContext()` was last
   * given.
   */
  #context = { subject: '', status: 2 };

  /**
   * Constructs an instance.
   *
   * @param {Array<string>} argv The program's `argv`: the name of the tool,
   *   and then the arguments.
   * @param {StandardStreams} streams The run's writes to stdout and stderr,
   *   over the I/O environment, which the run does its I/O through as
   *   `streams.io`.
   * @param {number} outputBufferSize How much output text, in UTF-16 code
   *   units, to hold before writing it.
   */
  constructor(argv, streams, outputBufferSize) {
    this.#argv    = argv;
    this.#streams = streams;
    this.#io      = streams.io;
    this.#output  = new RunOutput(streams, outputBufferSize);
  }

  //
  // Instance members
  //

  /**
   * Ends the run, however it ended: ends the system program's vat (and so
   * the user's program's, which it made), writes the output held, and closes
   * the result file. Any file which can't be closed is noted, to be reported
   * last.
   */
  finish() {
    const unhandled = [
      ...(this.#vat?.takeUnhandledErrors() ?? []),
      ...(this.#system?.end() ?? [])
    ];

    this.#streams.noteUnhandled(
      unhandled.map((e) => /** @type {*} */ (e).catalogMessage));
    this.#output.finish();
  }

  /**
   * Runs the system program.
   *
   * @returns {number} The exit status.
   */
  run() {
    const { grant, iotas } = this.#makeGrant();
    const system = SystemFlan.makeProgram(FviHost.#PROGRAM, iotas);

    this.#system = system;

    try {
      const face = /** @type {FabricForwarder} */ (system.init([grant], null));

      face.forward(FviHost.#RUN_METHOD, [], FviHost.#NO_KEYWORDS);
      return 0;
    } catch (e) {
      const status = system.exitStatusElseNull();

      if (status !== null) {
        return status;
      } else if (!(e instanceof FlanError)) {
        throw e;
      }

      this.#report(FviHost.#causeOf(e));
      return this.#context.status;
    }
  }

  /**
   * Makes the system program's grant.
   *
   * @returns {{ grant: FabricRecord, iotas: IotaFactory }} The grant, and the
   *   identities of the vat whose objects it holds.
   */
  #makeGrant() {
    const io     = this.#io;
    const output = this.#output;
    const flush  = () => output.flush();
    const stdout = output.streamFor(1);
    const stderr = output.streamFor(2);

    // The built-in objects are of a vat of the host's own, which runs nothing.
    const vat   = new Vat(StandardImports.of({
      stdout:     stdout.sink,
      stderr:     stderr.sink,
      stdin:      HostGrants.stdinOf(io, flush),
      fileSystem: HostGrants.fileOpenerOf(io, flush),
      vats:       VatMaker.STANDARD,
      terminal:   io.terminal ?? null,
      debugger:   true,
      argv:       this.#argv,
      env:        io.env ?? {}
    }));
    const iotas = /** @type {IotaFactory} */
      (vat.globalEnvironment.iotaFactory);

    this.#vat = vat;

    /**
     * Makes one of the host's functions.
     *
     * @param {string} name Its name, in the grant too.
     * @param {number} count How many arguments it takes.
     * @param {(...args: Array<*>) => (?BaseFabricValue|void)} func What it
     *   does. A result of nothing is `void`.
     * @returns {[string, FabricFunction]} The entry of the grant.
     */
    const hostFunction = (name, count, func) => [name,
      new FabricFunction(iotas.makeIota(name), count,
        (args) => func(...args) ?? null)];

    const grant = new FabricRecord([
      ...vat.grant.entries(),
      hostFunction('endPartialLine', 0, () => output.endPartialLine()),
      hostFunction('noteContext', 2, (subject, status) => {
        this.#context = {
          subject: subject.value, status: Number(status.value)
        };
      }),
      hostFunction('openResultFile', 3, (path, append, notTerminal) => {
        // The stream's name is what messages call it.
        const name = (path.value === '-') ? 'stdout' : path.value;

        return new FabricOutputStream(iotas.makeIota(name),
          output.openResultFile(path.value, append.value, notTerminal.value));
      }),
      hostFunction('setStreamDefaults', 2, (forStdout, forStderr) => {
        stdout.setDefaults(forStdout);
        stderr.setDefaults(forStderr);
      })
    ]);

    return { grant, iotas };
  }

  /**
   * Reports an error which the system program could not: one which ended its
   * vat, or which its run raised.
   *
   * @param {FlanError} error The error.
   */
  #report(error) {
    const { subject } = this.#context;
    const message     = FviHost.#messageOf(error);

    this.#io.writeMessage(
      ((subject === '') || FviHost.#isLocated(error))
        ? `${message}\n`
        : `${subject}: ${message}\n`);
  }

  //
  // Static members
  //

  /** @type {string} The system program. */
  static #PROGRAM = 'fviMain';

  /** @type {string} The method of the program's face which runs it. */
  static #RUN_METHOD = 'run';

  /** @type {ReadonlyMap<string, BaseFabricValue>} No keyword arguments. */
  static #NO_KEYWORDS = new Map();

  /** @type {string} The problem of a call of a vat which has ended. */
  static #VAT_ENDED = 'VatEnded';

  /** @type {string} The problem of a syntax error. */
  static #NOT_WELL_FORMED = 'NotWellFormed';

  /**
   * Gets the error to report for one which a call of the system program's vat
   * raised: for the `VatEnded` error, what ended it, and otherwise the error
   * itself.
   *
   * @param {FlanError} error The error.
   * @returns {FlanError} The error to report.
   */
  static #causeOf(error) {
    const cause = (error instanceof FlanRuntimeError)
      ? (error.value?.cause ?? null)
      : null;

    return ((cause !== null)
        && (FviHost.#problemNameOf(error) === FviHost.#VAT_ENDED))
      ? cause.carrier
      : error;
  }

  /**
   * Indicates whether an error's message has its location in what was being
   * read or parsed: whether it is a syntax error.
   *
   * @param {FlanError} error The error.
   * @returns {boolean} `true` iff it is.
   */
  static #isLocated(error) {
    return !(error instanceof FlanRuntimeError)
      || (error.value === null)
      || (FviHost.#problemNameOf(error) === FviHost.#NOT_WELL_FORMED);
  }

  /**
   * Gets the message of an error, without the location which a runtime error
   * has in the system program.
   *
   * @param {FlanError} error The error.
   * @returns {string} The message.
   */
  static #messageOf(error) {
    return (error instanceof FlanRuntimeError)
      ? error.catalogMessage
      : error.message;
  }

  /**
   * Gets the name of an error's problem in the catalog.
   *
   * @param {FlanError} error The error.
   * @returns {?string} The name, or `null` for none.
   */
  static #problemNameOf(error) {
    const value = (error instanceof FlanRuntimeError) ? error.value : null;

    return (value instanceof FabricError)
      ? ProblemCatalog.nameOfTag(value.problem.tag.string)
      : null;
  }

  static {
    Object.freeze(this);
  }
}
