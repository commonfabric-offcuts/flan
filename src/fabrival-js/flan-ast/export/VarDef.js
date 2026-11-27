import { FabricInstance } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */

/**
 * A `const` declaration, per the manual's Flan page: a statement which binds
 * a name to the value of an expression, for the statements after it. It holds
 * the name and the expression. The expression must produce a value; the
 * binding is for the statements which follow this one and not for this one.
 * Make one with {@link VarDef.of}.
 *
 * As a value, it is the instance
 * `core.flan.ast.VarDef@1 { name, expression }` (see the manual's page on
 * Flan AST types), whose `name` is a `symbol`; the getter {@link #name}
 * gives it as a plain JS string, as {@link VarDef.of} takes it.
 */
export class VarDef extends FabricInstance {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {string} The name, which may be any string. */
  #name;

  /** @type {FlanExpression} The expression whose value the name is bound to. */
  #expression;

  /**
   * Constructs an instance. Use {@link VarDef.of} rather than calling
   * this directly.
   *
   * @param {string} name The name.
   * @param {FlanExpression} expression The expression.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(name, expression, span = null) {
    if (typeof name !== 'string') {
      throw FabrivalArgumentError.mustBe('name', 'string');
    } else if (!AstPayload.isExpression(expression)) {
      throw FabrivalArgumentError.mustBe(
        'expression', 'Literal|VarRef|Construction|Call|Apply|VoidWrangler');
    }

    const theSpan = AstPayload.spanOf(span);

    super(VarDef.TAG, AstPayload.payload([
      ['expression', expression],
      ['name',       AstPayload.symbol(name)]
    ], theSpan));

    this.#name       = name;
    this.#expression = expression;
    this.#span       = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {FlanExpression} The expression. */
  get expression() {
    return this.#expression;
  }

  /** @returns {'varDef'} The kind of node this is. */
  get kind() {
    return 'varDef';
  }

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /** @type {string} The word which begins a declaration. */
  static KEYWORD = 'const';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('VarDef');

  /**
   * Makes an instance.
   *
   * @param {string} name The name.
   * @param {FlanExpression} expression The expression.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {VarDef} The instance.
   */
  static of(name, expression, span = null) {
    return new VarDef(name, expression, span);
  }

  static {
    Object.freeze(this);
  }
}
