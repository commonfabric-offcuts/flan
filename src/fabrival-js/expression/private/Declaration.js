import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { IdentifierUtil } from '@this/util';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#x/Environment').Environment} Environment */
/** @typedef {import('#x/Expression').Expression} Expression */

/**
 * A `const` declaration, per the manual's Flan page: a statement which binds
 * a name to the value of an expression, for the statements after it. It holds
 * the name, the expression, and the expression's source text, for errors.
 * Evaluating it evaluates the expression, which must produce a value; binding
 * the name is the work of whatever runs the statements (`Program`), since the
 * binding is for the statements which follow this one and not for this one.
 */
export class Declaration {
  /** @type {string} The name, an identifier. */
  #name;

  /** @type {string} The source text of the expression. */
  #text;

  /** @type {Expression} The expression whose value the name is bound to. */
  #expression;

  /**
   * Constructs an instance.
   *
   * @param {string} name The name, an identifier.
   * @param {string} text The source text of the expression.
   * @param {Expression} expression The expression.
   */
  constructor(name, text, expression) {
    if (!IdentifierUtil.isIdentifier(name)) {
      throw FabrivalArgumentError.mustBe('name', 'identifier');
    } else if (typeof text !== 'string') {
      throw FabrivalArgumentError.mustBe('text', 'string');
    } else if (typeof expression?.evaluateElseNull !== 'function') {
      // Not `instanceof`, which would make an import cycle.
      throw FabrivalArgumentError.mustBe('expression', 'Expression');
    }

    this.#name       = name;
    this.#text       = text;
    this.#expression = expression;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {Expression} The expression. */
  get expression() {
    return this.#expression;
  }

  /**
   * @returns {ReadonlyArray<string>} The names of the variables the
   * expression refers to, as `Expression#freeVariables` gives them. The
   * declaration's own name is one of them only if the expression refers to
   * it, in which case it is a reference to an earlier binding of that name:
   * this declaration's binding begins after it.
   */
  get freeVariables() {
    return this.#expression.freeVariables;
  }

  /** @returns {string} The name, an identifier. */
  get name() {
    return this.#name;
  }

  /** @returns {string} The source text of the expression. */
  get text() {
    return this.#text;
  }

  /**
   * Evaluates the expression in the given environment, for the value the name
   * is to be bound to. Wraps a runtime error, from the expression or from its
   * producing no value, in one that names the declaration's value.
   *
   * @param {Environment} env The environment.
   * @returns {BaseFabricValue} The value.
   * @throws {FabrivalRuntimeError} Thrown if the expression fails or produces
   *   no value.
   */
  evaluate(env) {
    try {
      const value = this.#expression.evaluateElseNull(env);

      if (value === null) {
        throw FabrivalRuntimeError.noValueFor(Declaration.#VALUE_USE);
      }

      return value;
    } catch (e) {
      if (e instanceof FabrivalRuntimeError) {
        throw FabrivalRuntimeError.inPart(
          Declaration.VALUE_NAME, this.#text, e);
      }
      throw e;
    }
  }

  //
  // Static members
  //

  /** @type {string} The word which begins a declaration. */
  static KEYWORD = 'const';

  /**
   * @type {string} What a declaration's value is called in an error which
   * names one.
   */
  static VALUE_NAME = '`const` value';

  /**
   * @type {string} What a declaration's value is for, with its article, in
   * the error for an expression which produces none.
   */
  static #VALUE_USE = 'the value of a `const`';

  static {
    Object.freeze(this);
  }
}
