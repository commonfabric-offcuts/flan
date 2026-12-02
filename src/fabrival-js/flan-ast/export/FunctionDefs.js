import { FabricInstance } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Function').Function} FlanFunction */

/**
 * A run of function definitions, per the manual's Flan page: a statement
 * which binds the names of one or more named functions to new functions made
 * from them, for the statements after it, as a `const` does, and for the
 * functions themselves. The functions are made first and then bound all
 * together (`letrec`), so that each function's body sees every name the run
 * binds, its own included, whatever their order. The syntax is a run of
 * adjacent statements each of which is a named `fn` and nothing else. Make one
 * with {@link FunctionDefs.of}.
 *
 * As a value, it is the instance
 * `core.flan.ast.FunctionDefs@1 { functions }` (see the manual's page on Flan
 * AST types), whose `functions` is an array of `Function`s, each with a
 * name, no two with the same one.
 */
export class FunctionDefs extends FabricInstance {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {ReadonlyArray<FlanFunction>} The functions, in order. */
  #functions;

  /**
   * Constructs an instance. Use {@link FunctionDefs.of} rather than calling
   * this directly.
   *
   * @param {Array<FlanFunction>} functions The functions, in order, at least
   *   one, each named, no two with the same name.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(functions, span = null) {
    if (!Array.isArray(functions) || (functions.length === 0)) {
      throw FabrivalArgumentError.mustBe('functions', FunctionDefs.#FUNCTIONS);
    }

    const names = new Set();

    for (const f of functions) {
      if ((f?.kind !== 'function') || (f.name === null)
          || names.has(f.name)) {
        throw FabrivalArgumentError.mustBe(
          'functions', FunctionDefs.#FUNCTIONS);
      }

      names.add(f.name);
    }

    const theFunctions = Object.freeze([...functions]);
    const theSpan      = AstPayload.spanOf(span);

    super(FunctionDefs.TAG, AstPayload.payload(
      [['functions', AstPayload.array(theFunctions)]], theSpan));

    this.#functions = theFunctions;
    this.#span      = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {ReadonlyArray<FlanFunction>} The functions, in order. */
  get functions() {
    return this.#functions;
  }

  /** @returns {'functionDefs'} The kind of node this is. */
  get kind() {
    return 'functionDefs';
  }

  /**
   * @returns {ReadonlyArray<string>} The names the run binds, those of its
   * functions, in order.
   */
  get names() {
    return /** @type {ReadonlyArray<string>} */ (
      this.#functions.map((f) => f.name));
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('FunctionDefs');

  /** @type {string} What the functions must be, for argument errors. */
  static #FUNCTIONS =
    'non-empty Array<Function>, each named, no name twice';

  /**
   * Makes an instance.
   *
   * @param {Array<FlanFunction>} functions The functions, in order, at least
   *   one, each named, no two with the same name.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {FunctionDefs} The instance.
   */
  static of(functions, span = null) {
    return new FunctionDefs(functions, span);
  }

  static {
    Object.freeze(this);
  }
}
