import { ProgramChecks } from '@this/cli-common';
import { FabricGlobals, ValuePrinter, Vat } from '@this/flan';

/** @typedef {import('@this/flan').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/flan').Environment} Environment */
/** @typedef {import('@this/flan').PrintFormat} PrintFormat */
/** @typedef {import('@this/flan').PrintTextStyle} PrintTextStyle */
/** @typedef {import('@this/flan').Function} FlanFunction */
/** @typedef {import('#p/ResultsOutput').ResultsOutput} ResultsOutput */

/**
 * The environment of a run of `fvi`. The whole run is one vat, and the
 * environment is its standard global environment, in which `globals` is always
 * bound; the program binds `it`, its parameter, to each value read (and has no
 * `it` with `--no-read`). The vat's streams print through the run's output, and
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

  //
  // Static members
  //

  /**
   * @type {string} The name of the variable bound to each value read (the
   * program's parameter for it), which is also the program when none is
   * given.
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
   * @param {object} [io] The I/O environment, for the facts about stdout
   *   (`isTTY`, `columns`) and stderr (`stderrIsTTY`, `stderrColumns`),
   *   which the streams' `isTerminal` and `columns` give, none if absent;
   *   and for `terminal`, the facility the vat's terminal object reaches the
   *   controlling terminal through (see `@this/std-core`'s
   *   `FabricTerminal`), none if absent.
   * @param {?FabricGlobals} [globals] The run's `globals`, whose `args`,
   *   `argv`, and `env` the vat's `cap:` holds, or `null` (the default) for
   *   none.
   * @returns {Vat} The vat.
   */
  static makeVat(outputOf, io = {}, globals = null) {
    const factsOf = (/** @type {number} */ fd) => {
      const isTerminal = Boolean((fd === 1) ? io.isTTY : io.stderrIsTTY);
      const columns    = (fd === 1) ? io.columns : io.stderrColumns;

      return { isTerminal, columns: isTerminal ? (columns ?? null) : null };
    };

    const sinkFor = (/** @type {number} */ fd) => Object.freeze({
      ...factsOf(fd),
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

    return new Vat({
      stdout:   sinkFor(1),
      stderr:   sinkFor(2),
      exit:     true,
      terminal: io.terminal ?? null,
      globals
    });
  }

  /**
   * Checks that every variable a program mentions is one the run binds: one
   * of the standard global environment's, `globals`, or `it`, which the
   * program binds itself unless there is no input. This is checked before
   * reading any input.
   *
   * @param {FlanFunction} program The program.
   * @param {Environment} globalEnv The standard global environment.
   * @param {boolean} noRead Whether there is no input (`--no-read`).
   * @returns {?{ message: string, span: ?{ path?: string, start?: number } }}
   *   The error for the first variable which is not bound (its message, and
   *   the span of where the variable is first written, or `null` if the
   *   parser gave it none), or `null` if every one is bound.
   */
  static unboundOf(program, globalEnv, noRead) {
    const item  = RunEnvironment.ITEM_VARIABLE;
    const bound = [...globalEnv.names, 'globals'];

    return ProgramChecks.unboundOf(program, bound, (name) =>
      ((noRead && (name === item))
        ? ' (there is no input with `--no-read`)'
        : ''));
  }

  /**
   * Makes the `globals` of a run.
   *
   * @param {object} io The I/O environment, for its environment variables
   *   and arguments.
   * @param {Array<BaseFabricValue>} args The values of `globals.args`.
   * @returns {FabricGlobals} The `globals`.
   */
  static globalsOf(io, args) {
    return FabricGlobals.from({ env: io.env ?? {}, argv: io.argv, args });
  }

  /**
   * Makes the environment of a run: the vat's standard global environment
   * with `globals` bound.
   *
   * @param {Vat} vat The run's one vat.
   * @param {FabricGlobals} globals The run's `globals` (see
   *   {@link RunEnvironment.globalsOf}).
   * @returns {RunEnvironment} The environment.
   */
  static withGlobals(vat, globals) {
    return new RunEnvironment(vat,
      vat.globalEnvironment.with('globals', globals));
  }

  static {
    Object.freeze(this);
  }
}
