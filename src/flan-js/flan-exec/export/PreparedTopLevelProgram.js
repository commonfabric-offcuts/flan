import { FabricFunction, IotaFactory } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { Function as FunctionNode } from '@this/flan-ast';

import { Frames } from '#p/Frames';
import { Environment } from '#x/Environment';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/**
 * @typedef {import('@this/error').FlanRuntimeError} FlanRuntimeError
 */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Translator').Translator} Translator */
/** @typedef {import('@this/flan-ast').Function} FlanFunction */
/** @typedef {import('@this/flan-ast').Program} Program */

/**
 * What the emit function throws when the handler of a result fails, so that
 * the failure reaches {@link PreparedTopLevelProgram#run}'s caller as it
 * was thrown, not as an error of the program's call of the emit function:
 * it is the handler's, as a result's writing is the tool's, not the
 * program's. Nothing in evaluation catches it, as nothing catches a
 * breaker's escape but its own block.
 */
class EmitSignal {
  /** @type {*} What the handler threw. */
  #thrown;

  /**
   * Constructs an instance.
   *
   * @param {*} thrown What the handler threw.
   */
  constructor(thrown) {
    this.#thrown = thrown;
    Object.freeze(this);
  }

  /** @returns {*} What the handler threw. */
  get thrown() {
    return this.#thrown;
  }

  static {
    Object.freeze(this);
  }
}

/**
 * A parsed top-level program made ready to run, in any number of
 * environments: what `FlanRuntime.prepareTopLevelProgram()` returns. The
 * program's body is a function (see `FlanParser.parseTopLevelProgram()`) of
 * the function to emit its results with and, if it has a second parameter,
 * of the value it runs against; {@link #run} runs it as a call of it would,
 * given a handler for the results, without making a function of it (so
 * that it takes no `iota` sequence number), with the program's imports
 * bound around it.
 */
export class PreparedTopLevelProgram {
  /**
   * @type {ExpressionExec} The body of the program's function, translated.
   */
  #body;

  /**
   * @type {ReadonlyArray<[string, BaseFabricValue]>} The bindings of the
   * program's imports, in order.
   */
  #imports;

  /**
   * @type {?string} The name of the parameter for the value the program
   * runs against, or `null` if it has none.
   */
  #item;

  /**
   * Constructs an instance. Use `FlanRuntime.prepareTopLevelProgram()`
   * rather than calling this directly.
   *
   * @param {Program} program The program: a `Program` whose body is a
   *   `Function` whose parameters are one or two `required` ones, the first
   *   named `Function.EMIT_NAME`.
   * @param {Translator} translator What translates it, with the parameters
   *   of evaluation it is prepared with.
   */
  constructor(program, translator) {
    const func   = (program?.kind === 'program') ? program.body : null;
    const params = (func?.kind === 'function') ? func.params : [];

    if ((params.length < 1) || (params.length > 2)
        || (params[0].name !== FunctionNode.EMIT_NAME)
        || params.some((p) => p.kind !== 'required')) {
      throw FlanArgError.mustBe('program',
        'a top-level program (a `Program` whose body is a `Function` of the '
        + 'emit function and an optional item)');
    }

    const theFunc = /** @type {FlanFunction} */ (func);
    const path    = program.span?.path ?? null;

    this.#imports = Object.freeze(translator.importBindingsOf(program));
    this.#item    = (params.length === 2) ? params[1].name : null;
    this.#body    = translator.translateExpression(theFunc.expr,
      theFunc.span?.path ?? path);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {?string} The name the value the program runs against is bound
   * to, or `null` if it runs against none.
   */
  get item() {
    return this.#item;
  }

  /**
   * Runs the program in the given environment, with its emit function
   * calling the given handler with each result as it is produced, and with
   * the given value bound to its item, if it has one. This is {@link
   * #runnerFor} for one run.
   *
   * @param {Environment} env The environment, which must bind every name
   *   which `FreeVariables.of()` gives for the program.
   * @param {(value: BaseFabricValue) => void} onResult The handler of the
   *   results.
   * @param {?BaseFabricValue} [item] The value the program runs against, if
   *   it has an item; `null` (the default) if it has none.
   * @throws {FlanRuntimeError} Thrown if a statement fails.
   */
  run(env, onResult, item = null) {
    this.runnerFor(onResult)(env, item);
  }

  /**
   * Makes a function which runs the program, any number of times, with an
   * emit function (one for each environment it runs in, the vat's own)
   * calling the given handler with each result as it is produced. Each run
   * binds the emit function and the item (if the program
   * has one) and evaluates the program's body: a statement is evaluated when
   * its turn comes and not before, so what a statement does (printing, say)
   * happens between the results on either side of it. A statement which
   * fails throws its runtime error, and the statements after it are not
   * evaluated. What the handler throws is thrown as it was, and ends the
   * run.
   *
   * @param {(value: BaseFabricValue) => void} onResult The handler of the
   *   results.
   * @returns {(env: Environment, item?: ?BaseFabricValue) => void} The
   *   function, which takes the environment (which must bind every name
   *   which `FreeVariables.of()` gives for the program) and the value the
   *   program runs against, if it has an item (`null`, the default, if it
   *   has none), and throws `FlanRuntimeError` if a statement fails.
   */
  runnerFor(onResult) {
    if (typeof onResult !== 'function') {
      throw FlanArgError.mustBe('onResult', 'function');
    }

    // It takes its one argument optionally: a statement which produces
    // `void` calls it with none (see `FlanParser.parseTopLevelProgram()`).
    const emitImpl = (/** @type {BaseFabricValue|undefined} */ value) => {
      if (value !== undefined) {
        try {
          onResult(value);
        } catch (e) {
          throw new EmitSignal(e);
        }
      }

      return null;
    };
    const body     = this.#body;
    const imports  = this.#imports;
    const itemName = this.#item;

    // The environment last run in, and it with the imports and then the
    // emit function bound (the imports around the program's function, its
    // parameters inside them): a runner is usually run many times in one
    // environment (once per value read, by `fvi`), and binding a name copies
    // the environment's bindings, so those bindings are made once per
    // environment, not once per run.
    /** @type {?Environment} */
    let lastEnv  = null;
    /** @type {?Environment} */
    let withEmit = null;

    return (env, item = null) => {
      if (!(env instanceof Environment)) {
        throw FlanArgError.mustBe('env', 'Environment');
      } else if ((item === null) !== (itemName === null)) {
        throw FlanArgError.mustBe('item',
          (itemName === null) ? 'null' : 'BaseFabricValue');
      }

      if (env !== lastEnv) {
        let outer = env;

        for (const [name, value] of imports) {
          outer = outer.with(name, value);
        }

        // The emit function is the vat's own: it is system-made, with an
        // `iota` of the vat's system-made sequence, which no other `iota`
        // of the vat has. One is made for each environment, so each vat
        // the runner runs in has its own. An environment of no vat (which
        // can make no function) gets one from a factory of its own.
        const iotas = env.iotaFactory ?? new IotaFactory();
        const emit  = new FabricFunction(
          iotas.makeSystemIota(PreparedTopLevelProgram.#EMIT_IOTA_NAME), 0,
          emitImpl, false, 1);

        lastEnv  = env;
        withEmit = outer.with(FunctionNode.EMIT_NAME, emit);
      }

      let inner = /** @type {Environment} */ (withEmit);

      if (itemName !== null) {
        inner = inner.with(itemName, /** @type {BaseFabricValue} */ (item));
      }

      // The run starts at the top of the program, as far as stack traces
      // go (see `Frames`), and leaves the state as it found it.
      const state       = Frames.state;
      const top         = state.top;
      const callSite    = state.callSite;
      const iotaFactory = state.iotaFactory;

      state.top         = null;
      state.callSite    = null;
      state.iotaFactory = inner.iotaFactory;

      try {
        body.evaluateElseNull(inner);
      } catch (e) {
        throw (e instanceof EmitSignal) ? e.thrown : e;
      } finally {
        state.top         = top;
        state.callSite    = callSite;
        state.iotaFactory = iotaFactory;
      }
    };
  }

  //
  // Static members
  //

  /** @type {string} The name of the emit functions' `iota`s. */
  static #EMIT_IOTA_NAME = 'emit';

  static {
    Object.freeze(this);
  }
}
