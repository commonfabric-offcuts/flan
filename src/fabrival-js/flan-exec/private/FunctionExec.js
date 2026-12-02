import { FabricArray, FabricFunction } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/**
 * @typedef {{ name: string, kind: 'required'|'optional'|'rest' }}
 *   FunctionParam A function's parameter, as the `Function` node holds it.
 */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * The executable form of a `Function`: what evaluating an `fn` does, which
 * is to make a new function (a `FabricFunction`, with the next `iota` of the
 * environment's vat, named after the function if it has a name) closing over
 * the environment. A call of that function binds the parameters to the
 * arguments (an optional parameter the call gives no argument for to no
 * value), and the function's own name to the function if it has one, in a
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
   *   most one rest.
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
    this.#expr     = expr;
    this.#span     = span;
    Object.freeze(this);
  }

  /**
   * @returns {?FlanSpan} The span an error about this function's expression
   * carries, or `null` if it has none.
   */
  get span() {
    return this.#span;
  }

  /**
   * Makes a new function closing over the environment.
   *
   * @param {Environment} env The environment, which must be of a vat.
   * @returns {FabricFunction} The function.
   */
  evaluateElseNull(env) {
    const iotaFactory = env.iotaFactory;

    if (iotaFactory === null) {
      throw FabrivalArgumentError.mustBe('env', 'an environment of a vat');
    }

    const name     = this.#name;
    const required = this.#required;
    const optional = this.#optional;
    const rest     = this.#rest;
    const expr     = this.#expr;
    let   self     = null;

    const body = (/** @type {Array<BaseFabricValue>} */ ...args) => {
      let callEnv = (name === null) ? env : env.with(name, self);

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

    self = new FabricFunction(iotaFactory.makeIota(name), required.length,
      body, rest !== null, optional.length);

    return self;
  }

  static {
    Object.freeze(this);
  }
}
