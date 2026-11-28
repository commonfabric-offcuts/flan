import {
  FabricGlobals, FreeVariables, ValuePrinter, VarRef, Vat
} from '@this/fabrival';

/** @typedef {import('@this/fabrival').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/fabrival').Environment} Environment */
/** @typedef {import('@this/fabrival').PrintFormat} PrintFormat */
/** @typedef {import('@this/fabrival').PrintTextStyle} PrintTextStyle */
/** @typedef {import('@this/fabrival').Program} Program */
/** @typedef {import('#p/ResultsOutput').ResultsOutput} ResultsOutput */

/**
 * The environment of a run of `fvi`. The whole run is one vat, and the
 * environment is its standard global environment, in which `globals` is
 * always bound, with `it` bound over that to each value read (or not at all
 * with `--no-read`). The vat's streams print through the run's output.
 */
export class RunEnvironment {
  /**
   * @type {Environment} The environment each evaluation starts from: the
   * standard global environment of the run's one vat, with `globals` bound.
   */
  #base;

  /**
   * Constructs an instance. Use {@link RunEnvironment.withGlobals}, which
   * makes one.
   *
   * @param {Environment} base The environment each evaluation starts from.
   */
  constructor(base) {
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
   * is also the statement list when none is given.
   */
  static ITEM_VARIABLE = 'it';

  /**
   * Makes the run's one vat, and gets its standard global environment. The
   * vat's streams print through the run's output, which does not exist until
   * the output is open, so their print sinks reach it through `outputOf`,
   * which is not called until something is printed.
   *
   * @param {() => ResultsOutput} outputOf Function that gets the run's
   *   output.
   * @returns {Environment} The vat's standard global environment.
   */
  static globalEnvironment(outputOf) {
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
      }
    });

    const vat = new Vat({ stdout: sinkFor(1), stderr: sinkFor(2) });

    return vat.globalEnvironment;
  }

  /**
   * Checks that every variable a program mentions is one the run binds: one
   * of the standard global environment's, `globals`, or `it` (unless there is
   * no input). This is checked before reading any input.
   *
   * @param {Program} program The program.
   * @param {Environment} globalEnv The standard global environment.
   * @param {boolean} noRead Whether there is no input (`--no-read`).
   * @returns {?{ message: string, span: ?{ path?: string, start?: number } }}
   *   The error for the first variable which is not bound (its message, and
   *   the span of where the variable is first written, or `null` if the
   *   parser gave it none), or `null` if every one is bound.
   */
  static unboundOf(program, globalEnv, noRead) {
    const bound = [
      ...globalEnv.names, 'globals',
      ...(noRead ? [] : [RunEnvironment.ITEM_VARIABLE])
    ];

    for (const variable of FreeVariables.occurrencesOf(program)) {
      const name = variable.name;

      if (!bound.includes(name)) {
        const hint = (noRead && (name === RunEnvironment.ITEM_VARIABLE))
          ? ' (there is no input with `--no-read`)'
          : '';
        const message = 'Unbound variable: '
          + `\`${VarRef.referenceTextOf(name)}\`${hint}.`;

        return { message, span: variable.span };
      }
    }

    return null;
  }

  /**
   * Makes the environment of a run: the standard global environment with
   * `globals` bound.
   *
   * @param {Environment} globalEnv The standard global environment.
   * @param {object} io The I/O environment, for its environment variables
   *   and arguments.
   * @param {Array<BaseFabricValue>} args The values of `globals.args`.
   * @returns {RunEnvironment} The environment.
   */
  static withGlobals(globalEnv, io, args) {
    return new RunEnvironment(globalEnv.with('globals', FabricGlobals.from({
      env:  io.env ?? {},
      argv: io.argv,
      args
    })));
  }

  static {
    Object.freeze(this);
  }
}
