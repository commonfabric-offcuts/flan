import { FlanArgError, FlanRuntimeError } from '@this/error';
import { FlanAst } from '@this/flan-ast';

import { Environment } from '#p/Environment';
import { ExecFrame } from '#p/ExecFrame';
import { Frames } from '#p/Frames';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Translator').Translator} Translator */
/** @typedef {import('@this/flan-ast').Message} Message */
/** @typedef {import('@this/flan-ast').Block} Block */
/** @typedef {import('@this/flan-ast').Call} Call */
/** @typedef {import('@this/flan-ast').Class} Class */
/** @typedef {import('@this/flan-ast').GuardCheck} GuardCheck */
/** @typedef {import('@this/flan-ast').Id} Id */
/** @typedef {import('@this/flan-ast').If} If */
/** @typedef {import('@this/flan-ast').Intrinsics} Intrinsics */
/** @typedef {import('@this/flan-ast').Literal} Literal */
/** @typedef {import('@this/flan-ast').Loop} Loop */
/** @typedef {import('@this/flan-ast').Program} Program */
/** @typedef {import('@this/flan-ast').Function} FlanFunction */
/** @typedef {import('@this/flan-ast').IsVoid} IsVoid */
/** @typedef {import('@this/flan-ast').Throw} Throw */
/** @typedef {import('@this/flan-ast').StaticRef} StaticRef */
/** @typedef {import('@this/flan-ast').Super} Super */
/** @typedef {import('@this/flan-ast').SuperConstruct} SuperConstruct */
/** @typedef {import('@this/flan-ast').Try} Try */
/** @typedef {import('@this/flan-ast').VarRef} VarRef */
/** @typedef {import('@this/flan-ast').VoidWrangler} VoidWrangler */

/**
 * A parsed expression, or a program whose body is one, made ready for
 * evaluation, in any number of environments: what `Vat#prepareExpression()`
 * and `Vat#prepareProgram()` return. Evaluating it does what the manual
 * specifies for the expression (a program's body, with its imports bound); an
 * expression may produce `void`, which {@link #evaluateElseNull} accepts and
 * {@link #evaluate} does not.
 */
export class PreparedExpression {
  /** @type {ExpressionExec} The expression, translated. */
  #exec;

  /** @type {number} Number of local slots the root activation frame needs. */
  #frameSize;

  /**
   * @type {ReadonlyArray<Id>} Ids of external variables read from the host
   * `Environment`, in capture slot order.
   */
  #externalIds;

  /**
   * @type {?WeakMap<Environment, ExecFrame>} Cached root frames by immutable
   * host `Environment` when this expression has external bindings and zero
   * local slots (mutable `Cell`s mutate in place).
   */
  #frameCache;

  /**
   * @type {?WeakMap<Environment, ReadonlyArray<*>>} Cached extracted external
   * binding arrays by immutable host `Environment` when this expression has
   * both external bindings and local slots.
   */
  #capturesCache;

  /**
   * Constructs an instance. Use `Vat#prepareExpression()` or
   * `Vat#prepareProgram()` rather than calling this directly.
   *
   * @param {Literal|VarRef|Call|Message|VoidWrangler|Intrinsics|Block|If
   *   |Loop|FlanFunction|Class|IsVoid|GuardCheck|Try|Throw|Super
   *   |SuperConstruct|StaticRef|Program}
   *   node The expression, an expression node; or the program, a `Program`
   *   whose body is an expression.
   * @param {Translator} translator What translates it, with the options
   *   of evaluation it is prepared with.
   */
  constructor(node, translator) {
    let translated;

    if (node?.kind === 'program') {
      translated = translator.translateProgram(/** @type {Program} */ (node));
    } else if (FlanAst.isExpression(node)) {
      translated = translator.translateExpression(node);
    } else {
      throw FlanArgError.mustBe('node', 'an expression node, or a `Program`');
    }

    this.#exec          = translated.exec;
    this.#frameSize     = translated.frameSize;
    this.#externalIds = translated.externalIds;
    const hasExternal   = (this.#externalIds.length > 0);
    this.#frameCache    = (hasExternal && (this.#frameSize === 0))
      ? new WeakMap()
      : null;
    this.#capturesCache = (hasExternal && (this.#frameSize > 0))
      ? new WeakMap()
      : null;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Evaluates the expression in the given environment, for its value: an
   * expression which produces `void` is a runtime error here.
   *
   * @param {Environment} env The environment, which must bind every name
   *   which `FreeVariables.of()` gives for the expression.
   * @returns {BaseFabricValue} The result.
   * @throws {FlanRuntimeError} Thrown if the expression fails or
   *   produces `void`.
   */
  evaluate(env) {
    const result = this.evaluateElseNull(env);

    if (result === null) {
      throw FlanRuntimeError.withSpan(
        FlanRuntimeError.voidFor('a result'), this.#exec.span);
    }

    return result;
  }

  /**
   * Evaluates the expression in the given environment, accepting that it may
   * produce `void`, as the top level of a program does.
   *
   * @param {Environment} env The environment, which must bind every name
   *   which `FreeVariables.of()` gives for the expression.
   * @returns {?BaseFabricValue} The result, or `null` if the expression
   *   produces `void`.
   * @throws {FlanRuntimeError} Thrown if the expression fails.
   */
  evaluateElseNull(env) {
    const checked = PreparedExpression.#checkEnv(env);
    let   frame;

    if (this.#frameCache !== null) {
      let cached = this.#frameCache.get(checked);

      if (cached === undefined) {
        cached = ExecFrame.fromEnvironment(checked, this.#externalIds, 0);
        this.#frameCache.set(checked, cached);
      }

      frame = cached;
    } else if (this.#capturesCache !== null) {
      let captures = this.#capturesCache.get(checked);

      if (captures === undefined) {
        captures = ExecFrame.extractExternal(checked, this.#externalIds);
        this.#capturesCache.set(checked, captures);
      }

      frame = new ExecFrame(
        new Array(this.#frameSize), captures, checked.iotaFactory);
    } else {
      frame = ExecFrame.fromEnvironment(
        checked, this.#externalIds, this.#frameSize);
    }

    // The evaluation starts at the top of the program, as far as stack
    // traces go (see `Frames`), and leaves the state as it found it.
    const state       = Frames.state;
    const top         = state.top;
    const callSite    = state.callSite;
    const iotaFactory = state.iotaFactory;

    state.top         = null;
    state.callSite    = null;
    state.iotaFactory = checked.iotaFactory;

    try {
      return this.#exec.evaluateElseNull(frame);
    } finally {
      state.top         = top;
      state.callSite    = callSite;
      state.iotaFactory = iotaFactory;
    }
  }

  //
  // Static members
  //

  /**
   * Checks that an argument is an environment.
   *
   * @param {Environment} env The argument.
   * @returns {Environment} `env`.
   */
  static #checkEnv(env) {
    if (!(env instanceof Environment)) {
      throw FlanArgError.mustBe('env', 'Environment');
    }

    return env;
  }

  static {
    Object.freeze(this);
  }
}
