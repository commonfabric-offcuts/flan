import { FabricArray, FabricFunction } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/**
 * @typedef {{ name: string,
 *   kind: 'required'|'optional'|'rest'|'keyword'|'optionalKeyword',
 *   key?: string }}
 *   FunctionParam A function's parameter, as the `Function` node holds it.
 */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#x/Environment').Environment} Environment */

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
 * (an optional one the call does not give to `void`), and the function's own
 * name to the function if it has one, in a
 * scope inside that environment, and evaluates the expression there. One
 * of the internal objects that `Translator` makes from a parsed expression.
 */
export class FunctionExec {
  /** @type {?string} The function's name, or `null` for none. */
  #name;

  /** @type {ReadonlyArray<string>} The required parameters' names. */
  #required;

  /** @type {ReadonlyArray<string>} The optional parameters' names. */
  #optional;

  /** @type {?string} The rest parameter's name, or `null` for none. */
  #rest;

  /**
   * @type {ReadonlyArray<{ key: string, name: string, optional: boolean }>}
   * The keyword parameters: each one's keyword, the name it binds, and
   * whether a call may leave it out.
   */
  #keywords;

  /** @type {ExpressionExec} The expression a call evaluates. */
  #expr;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {?string} name The function's name, or `null` for none.
   * @param {ReadonlyArray<FunctionParam>} params The parameters, as the
   *   node checked them: the required ones, then the optional ones, then at
   *   most one rest, then the keyword ones.
   * @param {ExpressionExec} expr The expression a call evaluates,
   *   translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   */
  constructor(name, params, expr, span) {
    const restParam = params.find((p) => (p.kind === 'rest'));

    this.#name     = name;
    this.#required = Object.freeze(
      params.filter((p) => (p.kind === 'required')).map((p) => p.name));
    this.#optional = Object.freeze(
      params.filter((p) => (p.kind === 'optional')).map((p) => p.name));
    this.#rest     = restParam?.name ?? null;
    this.#keywords = Object.freeze(params
      .filter((p) => (p.key !== undefined))
      .map((p) => Object.freeze({
        key:      /** @type {string} */ (p.key),
        name:     p.name,
        optional: (p.kind === 'optionalKeyword')
      })));
    this.#expr     = expr;
    this.#span     = span;
    Object.freeze(this);
  }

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
   * name, if it has one, in the scope of its expression.
   *
   * @param {Environment} env The environment, which must be of a vat.
   * @returns {FabricFunction} The function.
   */
  evaluateElseNull(env) {
    /** @type {FunctionScope} */
    const scope = { env: null };
    const self  = this.makeFunction(env, scope);
    const name  = this.#name;

    scope.env = (name === null) ? env : env.with(name, self);

    return self;
  }

  /**
   * Makes a new function, whose calls evaluate its expression in a scope
   * inside an environment given later, in the given holder, which must be
   * set before the function is first called: the environment it closes over.
   * This is how a run of function definitions (see `FunctionDefsExec`) makes
   * functions which close over the environment binding them all.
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
      throw FabrivalArgumentError.mustBe('env', 'an environment of a vat');
    }

    const required = this.#required;
    const optional = this.#optional;
    const rest     = this.#rest;
    const keywords = this.#keywords;
    const expr     = this.#expr;

    const body = (/** @type {Array<*>} */ ...args) => {
      let callEnv = /** @type {Environment} */ (scope.env);

      if (keywords.length !== 0) {
        // The keyword arguments, which the function has checked, come last
        // (see `FabricFunction`).
        const given = /** @type {ReadonlyMap<string, BaseFabricValue>} */ (
          args.pop());

        for (const k of keywords) {
          const value = given.get(k.key);

          callEnv = (value === undefined)
            ? callEnv.withVoid(k.name)
            : callEnv.with(k.name, value);
        }
      }

      for (let i = 0; i < required.length; i++) {
        callEnv = callEnv.with(required[i], args[i]);
      }

      for (let i = 0; i < optional.length; i++) {
        const at = required.length + i;

        callEnv = (at < args.length)
          ? callEnv.with(optional[i], args[at])
          : callEnv.withVoid(optional[i]);
      }

      if (rest !== null) {
        callEnv = callEnv.with(rest,
          new FabricArray(args.slice(required.length + optional.length)));
      }

      return expr.evaluateElseNull(callEnv);
    };

    return new FabricFunction(iotaFactory.makeIota(this.#name), required.length,
      body, rest !== null, optional.length,
      keywords.map(({ key, optional: opt }) => ({ key, optional: opt })));
  }

  static {
    Object.freeze(this);
  }
}
