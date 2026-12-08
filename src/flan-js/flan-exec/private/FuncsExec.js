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
 *
 * A class with a static side has it set up once all the names are bound,
 * so that its static code sees them all, the class's own included: first
 * every such class's static methods and helper functions, and then, class
 * by class in order, the static variables' initializers (see `ClassExec`).
 */
export class FuncsExec {
  /** @type {ReadonlyArray<DefinitionExec>} The functions, translated. */
  #functions;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /**
   * @type {ReadonlyArray<number>} The indexes in {@link #functions} of the
   * classes with a static side to set up.
   */
  #classSides;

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
    this.#functions  = Object.freeze([...functions]);
    this.#span       = span;
    this.#classSides = Object.freeze(this.#functions
      .map((f, i) => ((/** @type {*} */ (f)).hasClassSide === true) ? i : -1)
      .filter((i) => (i >= 0)));
    Object.freeze(this);
  }

  /** @returns {Array<string>} The functions' (and classes') names. */
  get names() {
    return this.#functions.map((f) => /** @type {string} */ (f.name));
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

      scope.env = result;

      if (this.#classSides.length !== 0) {
        this.#setUpClassSides(result);
      }
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }

    return result;
  }

  /**
   * Sets up the static sides of the classes which have them, once all the
   * names are bound: each one's static methods and helper functions, and
   * then each one's static variables.
   *
   * @param {Environment} env The environment the names are bound in.
   */
  #setUpClassSides(env) {
    /** @type {Array<() => void>} */
    const inits = [];

    for (const i of this.#classSides) {
      const cls  = /** @type {ClassExec} */ (this.#functions[i]);
      const init = cls.setUpClassSide(env.lookup(cls.name), env);

      if (init !== null) {
        inits.push(init);
      }
    }

    for (const init of inits) {
      init();
    }
  }

  static {
    Object.freeze(this);
  }
}
