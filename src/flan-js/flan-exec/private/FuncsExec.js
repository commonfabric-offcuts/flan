import { FlanRuntimeError } from '@this/error';

import { PendingVariables } from '#p/PendingVariables';

/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/FunctionExec').FunctionExec} FunctionExec */

/** @typedef {import('#p/ClassExec').ClassExec} ClassExec */

/**
 * @typedef {FunctionExec|ClassExec} DefinitionExec
 * A definition of a block's `funcs`, translated: a function statement's, or
 * a class statement's.
 */
/** @typedef {import('#p/FunctionExec').FunctionScope} FunctionScope */
/** @typedef {import('#p/Environment').Environment} Environment */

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
 * A class with a superclass evaluates its superclass expression as it is
 * made, in order: in the scope as it is then, which binds the names of the
 * definitions before it, and in which a name of the run's not yet made (the
 * class's own among them) is an error to read (see
 * `PendingVariables.definitions()`). So a class's superclass in the same
 * run comes before it.
 *
 * A class with a static side has it set up once all the names are bound,
 * so that its static code sees them all, the class's own included: first
 * every such class's static methods and helper functions, and then, class
 * by class in order, the static constructors (see `ClassExec`).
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
      const functions = this.#functions;

      for (let i = 0; i < functions.length; i++) {
        const f = functions[i];

        result = result.with(/** @type {string} */ (f.name),
          ((/** @type {*} */ (f)).hasSuperclass === true)
            ? this.#makeAfterSuperclass(f, i, env, result, scope)
            : f.makeFunction(env, scope));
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
   * Makes a class with a superclass (see the class's doc), whose superclass
   * expression is evaluated as it is made: with the scope its run's code
   * runs in being, for now, the names made so far, and the rest pending.
   *
   * @param {DefinitionExec} f The class.
   * @param {number} index Its index in the run.
   * @param {Environment} env The environment the run is made in.
   * @param {Environment} made That environment, with the names made so far.
   * @param {FunctionScope} scope The scope the run's code runs in.
   * @returns {*} The class.
   */
  #makeAfterSuperclass(f, index, env, made, scope) {
    const names     = this.names.slice(index);
    const variables = PendingVariables.definitions(names);
    let   provision = made;

    for (const [i, name] of names.entries()) {
      provision = provision.withVariable(name, variables[i]);
    }

    scope.env = provision;

    try {
      return f.makeFunction(env, scope);
    } finally {
      for (const variable of variables) {
        PendingVariables.settle(variable);
      }
      scope.env = null;
    }
  }

  /**
   * Sets up the static sides of the classes which have them, once all the
   * names are bound: each one's static methods and helper functions, and
   * then each one's static constructor.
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
