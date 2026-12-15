import { FabricArray, FabricFunction, FabricRecord } from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';

import { ErrorValues } from '#p/ErrorValues';
import { Frames } from '#p/Frames';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */

/** @typedef {import('@this/flan-ast').Param} Param */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/Environment').Environment} Environment */

/**
 * @typedef {{ env: ?Environment }} FunctionScope
 * The holder of the environment a function closes over, which is set once
 * the function is made (so that it can bind the function itself), before the
 * function is called.
 */

/**
 * The executable form of a `Function`: what evaluating an `fn` does, which
 * is to make a new function (a `FabricFunction`, with the next `iota` of the
 * environment's vat, named after the function if it has a name) closing over
 * the environment. A call of that function binds the parameters to the
 * arguments (an optional parameter the call gives no argument for to
 * `void`), each keyword parameter to the keyword argument of its keyword
 * (an optional one the call does not give to `void`), a keyword rest
 * parameter to a record of the keyword arguments no keyword parameter takes,
 * in a scope inside that environment, and evaluates the expression there. A
 * placeholder parameter (one with no name) takes its argument, or a rest
 * one its arguments, and binds nothing.
 * Evaluating the `fn` binds its own name (`(anonymous)` for an anonymous
 * one) to the function around the expression, where the expression refers
 * to it (see {@link #evaluateElseNull}). One of the internal objects that
 * `Translator` makes from a parsed expression.
 */
export class FunctionExec {
  /** @type {?string} The function's name, or `null` for none. */
  #name;

  /**
   * @type {ReadonlyArray<?string>} The required parameters' names, `null`
   * for a placeholder.
   */
  #required;

  /**
   * @type {ReadonlyArray<?string>} The optional parameters' names, `null`
   * for a placeholder.
   */
  #opt;

  /** @type {boolean} Whether there is a rest parameter. */
  #hasRest;

  /**
   * @type {?string} The rest parameter's name, or `null` for none or a
   * placeholder.
   */
  #rest;

  /**
   * @type {ReadonlyArray<{ key: string, name: ?string, opt: boolean }>}
   * The keyword parameters: each one's keyword, the name it binds (`null`
   * for a placeholder), and whether a call may leave it out.
   */
  #keywords;

  /** @type {boolean} Whether there is a keyword rest parameter. */
  #hasKeywordRest;

  /**
   * @type {?string} The keyword rest parameter's name, or `null` for none
   * or a placeholder.
   */
  #keywordRest;

  /** @type {ExpressionExec} The expression a call evaluates. */
  #expr;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /**
   * @type {?string} The name evaluating the `fn` binds to the function
   * around its expression (its own name, `(anonymous)` for an anonymous
   * one), or `null` to bind none, where the expression does not refer to it.
   */
  #selfName;

  /** @type {boolean} Whether a call may produce `void`. */
  #resultOpt;

  /**
   * Constructs an instance.
   *
   * @param {?string} name The function's name, or `null` for none.
   * @param {ReadonlyArray<Param>} params The parameters, as the
   *   node checked them: the required ones, then the optional ones, then at
   *   most one rest, then the keyword ones, then at most one keyword rest.
   * @param {ExpressionExec} expr The expression a call evaluates,
   *   translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   * @param {?string} [selfName] The name evaluating the `fn` binds to the
   *   function around its expression, or `null` (the default) for none.
   * @param {boolean} [resultOpt] Whether a call may produce `void` (the
   *   node's `resultOpt`); `true` (the default) for one which may.
   */
  constructor(name, params, expr, span, selfName = null, resultOpt = true) {
    const restParam        = params.find((p) => (p.paramKind === 'rest'));
    const keywordRestParam = params.find((p) => (p.paramKind === 'keywordRest'));

    this.#name     = name;
    this.#required = Object.freeze(
      params.filter((p) => (p.paramKind === 'required')).map((p) => p.name));
    this.#opt = Object.freeze(
      params.filter((p) => (p.paramKind === 'opt')).map((p) => p.name));
    this.#hasRest  = (restParam !== undefined);
    this.#rest     = restParam?.name ?? null;
    this.#keywords = Object.freeze(params
      .filter((p) => (p.key !== null))
      .map((p) => Object.freeze({
        key:      /** @type {string} */ (p.key),
        name:     p.name,
        opt: (p.paramKind === 'optKeyword')
      })));
    this.#hasKeywordRest = (keywordRestParam !== undefined);
    this.#keywordRest    = keywordRestParam?.name ?? null;
    this.#expr     = expr;
    this.#span     = span;
    this.#selfName = selfName;
    this.#resultOpt = resultOpt;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {?string} The function's name, or `null` for none. */
  get name() {
    return this.#name;
  }

  /**
   * @returns {?FlanSpan} The span an error about this function's expression
   * carries, or `null` if it has none.
   */
  get span() {
    return this.#span;
  }

  /**
   * Makes a new function closing over the environment, which binds its own
   * name (`(anonymous)` for an anonymous one) in the scope of its
   * expression, where the expression refers to it.
   *
   * @param {Environment} env The environment, which must be of a vat.
   * @returns {FabricFunction} The function.
   */
  evaluateElseNull(env) {
    /** @type {FunctionScope} */
    const scope = { env: null };
    const self  = this.makeFunction(env, scope);
    const name  = this.#selfName;

    scope.env = (name === null) ? env : env.with(name, self);

    return self;
  }

  /**
   * Makes a new function, whose calls evaluate its expression in a scope
   * inside an environment given later, in the given holder, which must be
   * set before the function is first called: the environment it closes over.
   * This is how a block's functions (see `FuncsExec`) make functions which
   * close over the environment binding them all.
   *
   * @param {Environment} env The environment the function is made in, which
   *   must be of a vat (which it takes its `iota` from).
   * @param {FunctionScope} scope The holder of the environment it closes
   *   over.
   * @returns {FabricFunction} The function.
   */
  makeFunction(env, scope) {
    const iotaFactory = env.iotaFactory;

    if (iotaFactory === null) {
      throw FlanArgError.mustBe('env', 'an environment of a vat');
    }

    const required = this.#required;
    const opt      = this.#opt;
    const hasRest  = this.#hasRest;
    const rest     = this.#rest;
    const keywords    = this.#keywords;
    const hasKeywordRest = this.#hasKeywordRest;
    const keywordRest = this.#keywordRest;
    const expr        = this.#expr;
    const name        = this.#name;
    const resultOpt   = this.#resultOpt;
    const unlocated   = (this.#span === null);

    const body = (/** @type {Array<*>} */ ...args) => {
      let callEnv = /** @type {Environment} */ (scope.env);

      if ((keywords.length !== 0) || hasKeywordRest) {
        // The keyword arguments, which the function has checked, come last
        // (see `FabricFunction`). They are bound by a function of their own,
        // which keeps this one's engine stack frame, which every level of a
        // recursion holds, as small as it was without them.
        callEnv = FunctionExec.#withKeywords(callEnv,
          /** @type {ReadonlyMap<string, BaseFabricValue>} */ (args.pop()),
          keywords, keywordRest);
      }

      for (let i = 0; i < required.length; i++) {
        const paramName = required[i];

        if (paramName !== null) {
          callEnv = callEnv.with(paramName, args[i]);
        }
      }

      for (let i = 0; i < opt.length; i++) {
        const paramName = opt[i];
        const at        = required.length + i;

        if (paramName !== null) {
          callEnv = (at < args.length)
            ? callEnv.with(paramName, args[at])
            : callEnv.withVoid(paramName);
        }
      }

      if (rest !== null) {
        callEnv = callEnv.with(rest,
          new FabricArray(args.slice(required.length + opt.length)));
      }

      // The activation, for stack traces (see `Frames`): pushed here, with
      // the call site the caller recorded, and popped on the way out, which
      // restores the call site too, for a native method which calls this
      // again. An error which is a catalogued problem becomes an `Error`
      // on its way out, its stack captured with this activation innermost.
      const state    = Frames.state;
      const caller   = state.top;
      const callSite = state.callSite;

      state.top = { name, callSite, caller, iotaFactory };

      try {
        const result = expr.evaluateElseNull(callEnv);

        if ((result === null) && !resultOpt) {
          // A function whose result is not marked `=> ?` must give a value.
          throw FlanRuntimeError.withSpan(
            FlanRuntimeError.voidFor(FunctionExec.#RESULT_USE), expr.span);
        }

        return result;
      } catch (e) {
        throw ErrorValues.carrierOf(e, iotaFactory, unlocated);
      } finally {
        state.top      = caller;
        state.callSite = callSite;
      }
    };

    return new FabricFunction(iotaFactory.makeIota(this.#name),
      required.length,
      body, hasRest, opt.length,
      keywords.map(({ key, opt: isOpt }) => ({ key, opt: isOpt })),
      hasKeywordRest);
  }

  //
  // Static members
  //

  /**
   * @type {string} What a function's result is for, in the error for one
   * which produces `void` where it may not.
   */
  static #RESULT_USE = 'the result of this function';

  /**
   * Binds a call's keyword arguments: each keyword parameter to the keyword
   * argument of its keyword (an optional one the call does not give to
   * `void`), and the keyword rest parameter, if there is one, to a record of
   * the keyword arguments no keyword parameter takes.
   *
   * @param {Environment} env The environment to bind them in.
   * @param {ReadonlyMap<string, BaseFabricValue>} given The keyword
   *   arguments, which the function has checked.
   * @param {ReadonlyArray<{ key: string, name: ?string, opt: boolean }>}
   *   keywords The keyword parameters (a placeholder's `name` `null`).
   * @param {?string} keywordRest The keyword rest parameter's name, or
   *   `null` for none or a placeholder.
   * @returns {Environment} The environment with them bound.
   */
  static #withKeywords(env, given, keywords, keywordRest) {
    let result = env;

    for (const k of keywords) {
      if (k.name === null) {
        continue;
      }

      const value = given.get(k.key);

      result = (value === undefined)
        ? result.withVoid(k.name)
        : result.with(k.name, value);
    }

    if (keywordRest !== null) {
      // The keyword arguments no keyword parameter takes, as a record.
      const others = [];

      for (const [key, value] of given) {
        if (!keywords.some((k) => (k.key === key))) {
          others.push([key, value]);
        }
      }

      result = result.with(keywordRest, new FabricRecord(others));
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
