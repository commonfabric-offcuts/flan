import { FabricInstance } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */

/**
 * An `escape`, per the manual's Flan page: an expression which makes a new
 * escaper (an object whose method `escape` ends the evaluation of this
 * expression early), binds a name to it for its expression, and evaluates
 * that expression. It produces what the expression produces, value or no
 * value, unless the escaper's `escape` is called while the expression is
 * being evaluated, in which case it produces at once what that call gives
 * it. The syntax `escape <name> { ... }` gives a block as the expression and
 * binds the escaper under the name `escape <name>` (which the forms `escape
 * <name>` and `escaper <name>` refer to); the node itself binds whatever
 * name it holds. Make one with {@link Escape.of}.
 *
 * As a value, it is the instance `core.flan.ast.Escape@1 { name, expr }`,
 * whose `name` is a `symbol` (see the manual's page on Flan AST types); the
 * getter {@link #name} gives it as a string.
 */
export class Escape extends FabricInstance {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {string} The name the escaper is bound to, any string. */
  #name;

  /** @type {FlanExpression} The expression evaluated with the name bound. */
  #expr;

  /**
   * Constructs an instance. Use {@link Escape.of} rather than calling this
   * directly.
   *
   * @param {string} name The name the escaper is bound to.
   * @param {FlanExpression} expr The expression evaluated with the name
   *   bound.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(name, expr, span = null) {
    if (typeof name !== 'string') {
      throw FabrivalArgumentError.mustBe('name', 'string');
    } else if (!AstPayload.isExpression(expr)) {
      throw FabrivalArgumentError.mustBe('expr', Escape.#EXPRESSION);
    }

    const theSpan = AstPayload.spanOf(span);

    super(Escape.TAG, AstPayload.payload([
      ['name', AstPayload.symbol(name)],
      ['expr', expr]
    ], theSpan));

    this.#name = name;
    this.#expr = expr;
    this.#span = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {FlanExpression} The expression evaluated with the name bound. */
  get expr() {
    return this.#expr;
  }

  /** @returns {'escape'} The kind of node this is. */
  get kind() {
    return 'escape';
  }

  /** @returns {string} The name the escaper is bound to. */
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

  /**
   * @type {string} The word which begins an escape's invocation `escape
   * <name>`, and the name of an escaper's one method.
   */
  static KEYWORD = 'escape';

  /** @type {string} The word which begins an `escape`: `block <name> {...}`. */
  static BLOCK_KEYWORD = 'block';

  /** @type {string} The word which begins `escaper <name>`. */
  static ESCAPER_KEYWORD = 'escaper';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Escape');

  /** @type {string} What the expression must be, for argument errors. */
  static #EXPRESSION =
    'Literal|VarRef|Call|Apply|VoidWrangler|Intrinsics|Block|If|Escape|Loop'
    + '|Function';

  /**
   * Gets the name the syntax binds an escaper to, for the name written after
   * `escape`: `escape <name>`, which is no identifier, so the plain name is
   * not bound.
   *
   * @param {string} name The name as written.
   * @returns {string} The bound name.
   */
  static bindingNameOf(name) {
    return `${Escape.KEYWORD} ${name}`;
  }

  /**
   * Makes an instance.
   *
   * @param {string} name The name the escaper is bound to.
   * @param {FlanExpression} expr The expression evaluated with the name
   *   bound.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {Escape} The instance.
   */
  static of(name, expr, span = null) {
    return new Escape(name, expr, span);
  }

  static {
    Object.freeze(this);
  }
}
