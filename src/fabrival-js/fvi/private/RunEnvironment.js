import { ProgramChecks } from '@this/cli-common';
import { FabricGlobals, ValuePrinter, Vat } from '@this/fabrival';

/** @typedef {import('@this/fabrival').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/fabrival').Environment} Environment */
/** @typedef {import('@this/fabrival').PrintFormat} PrintFormat */
/** @typedef {import('@this/fabrival').PrintTextStyle} PrintTextStyle */
/** @typedef {import('@this/fabrival').StatementSequence} StatementSequence */
/** @typedef {import('#p/ResultsOutput').ResultsOutput} ResultsOutput */

/**
 * The environment of a run of `fvi`. The whole run is one vat, and the
 * environment is its standard global environment, in which `globals` is
 * always bound, with `it` bound over that to each value read (or not at all
 * with `--no-read`). The vat's streams print through the run's output, and
 * its exit breaker (`exit`) ends the whole run.
 */
export class RunEnvironment {
  /** @type {Vat} The run's one vat. */
  #vat;

  /**
   * @type {Environment} The environment each evaluation starts from: the
   * standard global environment of the run's one vat, with `globals` bound.
   */
  #base;

  /**
   * Constructs an instance. Use {@link RunEnvironment.withGlobals}, which
   * makes one.
   *
   * @param {Vat} vat The run's one vat.
   * @param {Environment} base The environment each evaluation starts from.
   */
  constructor(vat, base) {
    this.#vat  = vat;
    this.#base = base;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {Environment} The environment each evaluation starts from: the
   * standard global environment, with `globals` bound.
   */
  get base() {
    return this.#base;
  }

  /**
   * Gets the exit status a thrown value gives, if it is an escape by the
   * vat's exit breaker (a call of `exit.break(...)`), which ends the run.
   *
   * @param {*} thrown A value which was thrown.
   * @returns {?number} The status, or `null` if `thrown` is not such an
   *   escape.
   */
  exitStatusOf(thrown) {
    return this.#vat.exitStatusOf(thrown);
  }

  /**
   * Marks the run's program as finished, however the run ended: after this,
   * `exit.break(...)` is an error.
   */
  finish() {
    this.#vat.finish();
  }

  /**
   * Gets the environment for evaluating against one value read: {@link #base},
   * with `it` bound to the value.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {Environment} The environment.
   */
  withItem(value) {
    return this.#base.with(RunEnvironment.ITEM_VARIABLE, value);
  }

  //
  // Static members
  //

  /**
   * @type {string} The name of the variable bound to each value read, which
   * is also the statement sequence when none is given.
   */
  static ITEM_VARIABLE = 'it';

  /**
   * Makes the run's one vat, with its exit breaker. The vat's streams print
   * through the run's output, which does not exist until the output is open,
   * so their print sinks reach it through `outputOf`, which is not called
   * until something is printed.
   *
   * @param {() => ResultsOutput} outputOf Function that gets the run's
   *   output.
   * @returns {Vat} The vat.
   */
  static makeVat(outputOf) {
    const sinkFor = (/** @type {number} */ fd) => Object.freeze({
      printStr: (/** @type {string} */ text,
          /** @type {?PrintTextStyle} */ style) => {
        outputOf().printStr(fd, text, style);
      },
      printValue: (/** @type {BaseFabricValue} */ value,
          /** @type {PrintFormat} */ format) => {
        const output = outputOf();

        output.printValue(
          fd, new ValuePrinter(output.formatFor(fd, format)), value);
      },
      writeBytes: (/** @type {Uint8Array} */ bytes) => {
        outputOf().writeBytes(fd, bytes);
      }
    });

    return new Vat({ stdout: sinkFor(1), stderr: sinkFor(2), exit: true });
  }

  /**
   * Checks that every variable a program mentions is one the run binds: one
   * of the standard global environment's, `globals`, or `it` (unless there is
   * no input). This is checked before reading any input.
   *
   * @param {StatementSequence} program The program.
   * @param {Environment} globalEnv The standard global environment.
   * @param {boolean} noRead Whether there is no input (`--no-read`).
   * @returns {?{ message: string, span: ?{ path?: string, start?: number } }}
   *   The error for the first variable which is not bound (its message, and
   *   the span of where the variable is first written, or `null` if the
   *   parser gave it none), or `null` if every one is bound.
   */
  static unboundOf(program, globalEnv, noRead) {
    const item  = RunEnvironment.ITEM_VARIABLE;
    const bound = [...globalEnv.names, 'globals', ...(noRead ? [] : [item])];

    return ProgramChecks.unboundOf(program, bound, (name) =>
      ((noRead && (name === item))
        ? ' (there is no input with `--no-read`)'
        : ''));
  }

  /**
   * Makes the environment of a run: the vat's standard global environment
   * with `globals` bound.
   *
   * @param {Vat} vat The run's one vat.
   * @param {object} io The I/O environment, for its environment variables
   *   and arguments.
   * @param {Array<BaseFabricValue>} args The values of `globals.args`.
   * @returns {RunEnvironment} The environment.
   */
  static withGlobals(vat, io, args) {
    const globals =
      FabricGlobals.from({ env: io.env ?? {}, argv: io.argv, args });

    return new RunEnvironment(vat,
      vat.globalEnvironment.with('globals', globals));
  }

  static {
    Object.freeze(this);
  }
}
