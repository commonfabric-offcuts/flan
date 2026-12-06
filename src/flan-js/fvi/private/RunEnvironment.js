import { CommandLinePrelude, ProgramChecks } from '@this/cli-common';
import {
  FreeVariables, StandardImports, ValuePrinter, Vat
} from '@this/flan';

/** @typedef {import('@this/flan').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/flan').Environment} Environment */
/** @typedef {import('@this/flan').PrintFormat} PrintFormat */
/** @typedef {import('@this/flan').PrintTextStyle} PrintTextStyle */
/** @typedef {import('@this/flan').Program} Program */
/** @typedef {import('#p/ResultsOutput').ResultsOutput} ResultsOutput */

/**
 * The environment of a run of `fvi`. The whole run is one vat, and the
 * environment is its global environment, which binds no names, with the
 * command-line prelude (`CommandLinePrelude`) around a program given on the
 * command line, but not around one loaded with `--load-from`: the program
 * imports the rest of what it uses, and binds `it`, its parameter, to each
 * value read (and has no `it` with `--no-read`). The vat's streams print
 * through the run's output, and its exit breaker (`exit`) ends the whole
 * run.
 */
export class RunEnvironment {
  /** @type {Vat} The run's one vat. */
  #vat;

  /**
   * @type {Environment} The environment each evaluation starts from: the
   * global environment of the run's one vat, with the command-line
   * prelude's bindings of the names the program uses if it has the
   * prelude.
   */
  #base;

  /**
   * Constructs an instance. Use {@link RunEnvironment.of}, which makes one.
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
   * vat's global environment, with the command-line prelude's bindings of
   * the names the program uses if it has the prelude.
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
   * Makes the run's one vat, from the standard import resolution
   * (`StandardImports`), with an exit breaker, and no `stdin` or
   * `fileSystem`. The vat's streams print through the run's output, which
   * does not exist until the output is open, so their print sinks reach it
   * through `outputOf`, which is not called until something is printed.
   *
   * @param {() => ResultsOutput} outputOf Function that gets the run's
   *   output.
   * @param {object} [io] The I/O environment, for the facts about stdout
   *   (`isTTY`, `columns`) and stderr (`stderrIsTTY`, `stderrColumns`),
   *   which the streams' `isTerminal` and `columns` give, none if absent;
   *   and for `terminal`, the facility the vat's terminal object reaches the
   *   controlling terminal through (see `@this/std-core`'s
   *   `FabricTerminal`), none if absent.
   * @param {?{ args: Array<BaseFabricValue>, argv: Array<string>,
   *   env: object }} [runArgs] The run's `args`, `argv`, and `env`, which
   *   the vat's `cap:` holds (see `StandardImports.of()`), or `null` (the
   *   default) for none.
   * @returns {Vat} The vat.
   */
  static makeVat(outputOf, io = {}, runArgs = null) {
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

    return new Vat(StandardImports.of({
      stdout:   sinkFor(1),
      stderr:   sinkFor(2),
      exit:     true,
      terminal: io.terminal ?? null,
      ...(runArgs ?? {})
    }));
  }

  /**
   * Checks that every variable a program mentions is one the run binds:
   * one the program imports or declares, one of the command-line prelude's
   * if the program has it, or `it`, which the program binds itself unless
   * there is no input. This is checked before reading any input.
   *
   * @param {Program} program The program.
   * @param {boolean} noRead Whether there is no input (`--no-read`).
   * @param {?Vat} [prelude] The run's vat, if the program has the
   *   command-line prelude (given on the command line), whose bindings it
   *   gives; `null` (the default) if not (loaded with `--load-from`).
   * @returns {?{ message: string, span: ?{ path?: string, start?: number } }}
   *   The error for the first variable which is not bound (its message, and
   *   the span of where the variable is first written, or `null` if the
   *   parser gave it none), or `null` if every one is bound.
   */
  static unboundOf(program, noRead, prelude = null) {
    const item  = RunEnvironment.ITEM_VARIABLE;
    const bound = (prelude === null)
      ? []
      : CommandLinePrelude.bindingsOf(prelude).keys();

    return ProgramChecks.unboundOf(program, bound, (name) =>
      ((noRead && (name === item))
        ? ' (there is no input with `--no-read`)'
        : ProgramChecks.hintOf(name)));
  }

  /**
   * Makes the `args`, `argv`, and `env` of a run, which the vat's `cap:`
   * holds, as {@link RunEnvironment.makeVat} takes them.
   *
   * @param {object} io The I/O environment, for its environment variables
   *   and arguments.
   * @param {Array<BaseFabricValue>} args The values of `args`.
   * @returns {{ args: Array<BaseFabricValue>, argv: Array<string>,
   *   env: object }} The `args`, `argv`, and `env`.
   */
  static runArgsOf(io, args) {
    return { args, argv: io.argv, env: io.env ?? {} };
  }

  /**
   * Makes the environment of a run: the vat's global environment, with the
   * command-line prelude's bindings of the names the program uses if it has
   * the prelude.
   *
   * @param {Vat} vat The run's one vat.
   * @param {?Program} [preludeFor] The program, if it has the command-line
   *   prelude (given on the command line), whose free names are bound from
   *   it; `null` (the default) if not (loaded with `--load-from`).
   * @returns {RunEnvironment} The environment.
   */
  static of(vat, preludeFor = null) {
    return new RunEnvironment(vat, (preludeFor === null)
      ? vat.globalEnvironment
      : CommandLinePrelude.environmentOf(vat, FreeVariables.of(preludeFor)));
  }

  static {
    Object.freeze(this);
  }
}
