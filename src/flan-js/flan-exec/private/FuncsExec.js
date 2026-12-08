import { FlanRuntimeError } from '@this/error';

/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/FunctionExec').FunctionExec} FunctionExec */

/** @typedef {import('#p/ClassExec').ClassExec} ClassExec */

/**
 * @typedef {FunctionExec|ClassExec} DefinitionExec
 * A definition of a block's `funcs`, translated: a function statement's, or
 * a class statement's.
 */
/** @typedef {import('#p/FunctionExec').FunctionScope} FunctionScope */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * The executable form of a block's `funcs`: what making them does, which is
 * to make each of its functions, in order, and then bind all their names
 * together, with `letrec` semantics: every function closes over the one
 * environment which binds them all (the environment they are made in, plus
 * those bindings), so that each can call any of them, itself included. One of
 * the internal objects that `Translator` makes from a parsed program or
 * expression; the block which holds one evaluates what follows in the
 * environment {@link #bind} gives.
 */
export class FuncsExec {
  /** @type {ReadonlyArray<DefinitionExec>} The functions, translated. */
  #functions;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {ReadonlyArray<DefinitionExec>} functions The functions (and
   *   classes), translated, each
   *   with a name, no two with the same one.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   */
  constructor(functions, span) {
    this.#functions = Object.freeze([...functions]);
    this.#span      = span;
    Object.freeze(this);
  }

  /**
   * Makes the functions and binds their names.
   *
   * @param {Environment} env The environment they are made in, which must be
   *   of a vat.
   * @returns {Environment} That environment with the functions' names
   *   bound, for what follows them.
   */
  bind(env) {
    /** @type {FunctionScope} */
    const scope  = { env: null };
    let   result = env;

    try {
      for (const f of this.#functions) {
        result = result.with(/** @type {string} */ (f.name),
          f.makeFunction(env, scope));
      }
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }

    scope.env = result;

    return result;
  }

  static {
    Object.freeze(this);
  }
}
