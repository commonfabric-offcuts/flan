import { FabricFunction, IotaFactory } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { Function as FunctionNode } from '@this/flan-ast';

import { Environment } from '#p/Environment';
import { ExecFrame } from '#p/ExecFrame';
import { Frames } from '#p/Frames';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/**
 * @typedef {import('@this/error').FlanRuntimeError} FlanRuntimeError
 */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Translator').Translator} Translator */
/** @typedef {import('@this/flan-ast').Function} FlanFunction */
/** @typedef {import('@this/flan-ast').Id} Id */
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
 * environments: what `Vat#prepareTopLevelProgram()` returns. The
 * program's body is a function (see `FlanParser.parseTopLevelProgram()`) of
 * the function to emit its results with and, if it declares a second
 * argument, of the value it runs against (which a placeholder argument takes
 * and binds to no name); {@link #run} runs it as a call of it would,
 * given a handler for the results, without making a function of it (so
 * that it takes no `iota` sequence number), with the program's imports
 * bound as constants around it.
 */
export class PreparedTopLevelProgram {
  /**
   * @type {ExpressionExec} The body of the program's function, translated.
   */
  #body;

  /** @type {number} Local slot index for the emit function. */
  #emitSlot;

  /** @type {number} Local slot index for the item, or `-1` if it has none. */
  #itemSlot;

  /** @type {number} Number of local slots the root activation frame needs. */
  #frameSize;

  /**
   * @type {ReadonlyArray<Id>} Ids of external variables read from the host
   * `Environment`, in capture slot order.
   */
  #externalIds;

  /**
   * @type {boolean} Whether the program runs against a value: whether its
   * function declares an argument for one, a placeholder included.
   */
  #takesItem;

  /**
   * @type {?string} The name of the argument for the value the program runs
   * against, or `null` if it has none or the argument is a placeholder.
   */
  #item;

  /**
   * Constructs an instance. Use `Vat#prepareTopLevelProgram()` rather than
   * calling this directly.
   *
   * @param {Program} program The program: a `Program` whose body is a
   *   `Function` declaring one or two `required` arguments, the first named
   *   `Function.EMIT_NAME`.
   * @param {Translator} translator What translates it, with the options of
   *   evaluation it is prepared with.
   */
  constructor(program, translator) {
    const func     = (program?.kind === 'program') ? program.body : null;
    const argDecls = (func?.kind === 'function') ? func.args : [];

    if ((argDecls.length < 1) || (argDecls.length > 2)
        || (argDecls[0].id !== FunctionNode.EMIT_NAME)
        || (/** @type {FlanFunction} */ (func).resultGuard !== null)
        || argDecls.some((a) => (a.argKind !== 'required')
          || (a.guard !== null))) {
      throw FlanArgError.mustBe('program',
        'a top-level program (a `Program` whose body is a `Function` of the '
        + 'emit function and an optional item)');
    }

    const theFunc    = /** @type {FlanFunction} */ (func);
    const translated = translator.translateTopLevelProgram(program, theFunc);

    this.#body          = translated.body;
    this.#emitSlot      = translated.emitSlot;
    this.#itemSlot      = translated.itemSlot;
    this.#frameSize     = translated.frameSize;
    this.#externalIds = translated.externalIds;
    this.#takesItem     = (argDecls.length === 2);
    this.#item          = this.#takesItem ? argDecls[1].id : null;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {?string} The name the value the program runs against is bound
   * to, or `null` if it runs against none or binds it to no name (see
   * {@link #takesItem}).
   */
  get item() {
    return this.#item;
  }

  /**
   * @returns {boolean} Whether the program runs against a value, which a
   * run must then be given, whether it binds it to a name or, with a
   * placeholder argument, to none.
   */
  get takesItem() {
    return this.#takesItem;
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
   *   it takes one (see {@link #takesItem}); `null` (the default) if not.
   * @throws {FlanRuntimeError} Thrown if a statement fails.
   */
  run(env, onResult, item = null) {
    this.runnerFor(onResult)(env, item);
  }

  /**
   * Makes a function which runs the program, any number of times, with an
   * emit function (one for each environment it runs in, the vat's own)
   * calling the given handler with each result as it is produced. Each run
   * binds the emit function and the item (if the program has one and it is
   * not a placeholder) in a fresh activation frame and evaluates the
   * program's body: a statement is evaluated when its turn comes and not
   * before, so what a statement does (printing, say) happens between the
   * results on either side of it. A statement which fails throws its runtime
   * error, and the statements after it are not evaluated. What the handler
   * throws is thrown as it was, and ends the run.
   *
   * @param {(value: BaseFabricValue) => void} onResult The handler of the
   *   results.
   * @returns {(env: Environment, item?: ?BaseFabricValue) => void} The
   *   function, which takes the environment (which must bind every name
   *   which `FreeVariables.of()` gives for the program) and the value the
   *   program runs against, if it takes one (`null`, the default, if not),
   *   and throws `FlanRuntimeError` if a statement fails.
   */
  runnerFor(onResult) {
    if (typeof onResult !== 'function') {
      throw FlanArgError.mustBe('onResult', 'function');
    }

    // It takes its one argument optionally: a statement which produces
    // `void` calls it with none (see `FlanParser.parseTopLevelProgram()`).
    /** @type {import('@this/data-model').FunctionBody} */
    const emitImpl = ([value]) => {
      if (value !== undefined) {
        try {
          onResult(value);
        } catch (e) {
          throw new EmitSignal(e);
        }
      }

      return null;
    };
    const body          = this.#body;
    const emitSlot      = this.#emitSlot;
    const itemSlot      = this.#itemSlot;
    const frameSize     = this.#frameSize;
    const externalIds = this.#externalIds;
    const takesItem     = this.#takesItem;

    /** @type {?Environment} */
    let lastEnv      = null;
    /** @type {?FabricFunction} */
    let emit         = null;
    /** @type {ReadonlyArray<*>} */
    let rootCaptures = ExecFrame.EMPTY;

    return (env, item = null) => {
      if (!(env instanceof Environment)) {
        throw FlanArgError.mustBe('env', 'Environment');
      } else if ((item === null) === takesItem) {
        throw FlanArgError.mustBe('item',
          takesItem ? 'BaseFabricValue' : 'null');
      }

      if (env !== lastEnv) {
        // The emit function is the vat's own, with the next `iota` of the
        // vat's sequence. One is made for each environment, so each vat
        // the runner runs in has its own. An environment of no vat (which
        // can make no function) gets one from a factory of its own.
        const iotas = env.iotaFactory ?? new IotaFactory();

        emit = new FabricFunction(
          iotas.makeIota(PreparedTopLevelProgram.#EMIT_IOTA_NAME), 0,
          emitImpl, false, 1);

        if (externalIds.length === 0) {
          rootCaptures = ExecFrame.EMPTY;
        } else {
          const caps = new Array(externalIds.length);

          for (let i = 0; i < externalIds.length; i++) {
            caps[i] = env.rawBindingOf(externalIds[i]);
          }

          rootCaptures = caps;
        }

        lastEnv = env;
      }

      const locals = new Array(frameSize);

      locals[emitSlot] = emit;

      if (itemSlot >= 0) {
        locals[itemSlot] = item;
      }

      const frame = new ExecFrame(locals, rootCaptures, env.iotaFactory);

      // The run starts at the top of the program, as far as stack traces
      // go (see `Frames`), and leaves the state as it found it.
      const state       = Frames.state;
      const top         = state.top;
      const callSite    = state.callSite;
      const iotaFactory = state.iotaFactory;

      state.top         = null;
      state.callSite    = null;
      state.iotaFactory = env.iotaFactory;

      try {
        body.evaluateElseNull(frame);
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
