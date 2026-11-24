import { FabricInstance } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Expression').Expression} Expression */

/**
 * A `const` declaration, per the manual's Flan page: a statement which binds
 * a name to the value of an expression, for the statements after it. It holds
 * the name, the expression, and the expression's source text, for errors.
 * The expression must produce a value; the binding is for the statements
 * which follow this one and not for this one. Make one with
 * {@link Declaration.of}.
 *
 * As a value, it is the instance
 * `core.flan.ast.Declaration@1 { name, expression }` (see the manual's page on
 * Flan AST types).
 */
export class Declaration extends FabricInstance {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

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
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(name, text, expression, span = null) {
    if (typeof name !== 'string') {
      throw FabrivalArgumentError.mustBe('name', 'string');
    } else if (typeof text !== 'string') {
      throw FabrivalArgumentError.mustBe('text', 'string');
    } else if (expression?.kind !== 'expression') {
      // Not `instanceof`, which would make an import cycle.
      throw FabrivalArgumentError.mustBe('expression', 'Expression');
    }

    const theSpan = AstPayload.spanOf(span);

    super(Declaration.TAG, AstPayload.payload([
      ['expression', expression],
      ['name',       AstPayload.string(name)]
    ], theSpan));

    this.#name       = name;
    this.#text       = text;
    this.#expression = expression;
    this.#span       = theSpan;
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

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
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

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Declaration');

  /**
   * Makes an instance.
   *
   * @param {string} name The name.
   * @param {string} text The source text of the expression.
   * @param {Expression} expression The expression.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {Declaration} The instance.
   */
  static of(name, text, expression, span = null) {
    return new Declaration(name, text, expression, span);
  }

  static {
    Object.freeze(this);
  }
}
