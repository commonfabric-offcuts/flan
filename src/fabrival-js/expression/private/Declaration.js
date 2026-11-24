import { FabrivalArgumentError } from '@this/error';

/** @typedef {import('#x/Expression').Expression} Expression */

/**
 * A `const` declaration, per the manual's Flan page: a statement which binds
 * a name to the value of an expression, for the statements after it. It holds
 * the name, the expression, and the expression's source text, for errors.
 * The expression must produce a value; the binding is for the statements
 * which follow this one and not for this one. Make one with
 * {@link Declaration.of}.
 */
export class Declaration {
  /** @type {string} The name, which may be any string. */
  #name;

  /** @type {string} The source text of the expression. */
  #text;

  /** @type {Expression} The expression whose value the name is bound to. */
  #expression;

  /**
   * Constructs an instance. Use {@link Declaration.of} rather than calling
   * this directly.
   *
   * @param {string} name The name.
   * @param {string} text The source text of the expression.
   * @param {Expression} expression The expression.
   */
  constructor(name, text, expression) {
    if (typeof name !== 'string') {
      throw FabrivalArgumentError.mustBe('name', 'string');
    } else if (typeof text !== 'string') {
      throw FabrivalArgumentError.mustBe('text', 'string');
    } else if (expression?.kind !== 'expression') {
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

  /** @returns {'declaration'} The kind of node this is. */
  get kind() {
    return 'declaration';
  }

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  /** @returns {string} The source text of the expression. */
  get text() {
    return this.#text;
  }

  //
  // Static members
  //

  /** @type {string} The word which begins a declaration. */
  static KEYWORD = 'const';

  /**
   * Makes an instance.
   *
   * @param {string} name The name.
   * @param {string} text The source text of the expression.
   * @param {Expression} expression The expression.
   * @returns {Declaration} The instance.
   */
  static of(name, text, expression) {
    return new Declaration(name, text, expression);
  }

  static {
    Object.freeze(this);
  }
}
