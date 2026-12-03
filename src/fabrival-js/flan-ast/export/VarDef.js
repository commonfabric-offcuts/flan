import { FabricBoolean, FabricInstance } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */

/**
 * A declaration, `const` or `let`, per the manual's Flan page: a statement
 * which binds a name to the value of an expression, for the statements after
 * it. It holds the name and the expression. The expression must produce a
 * value, unless the declaration is optional, which binds the name to `void`
 * where the expression produces `void` (as an omitted optional parameter is
 * bound), which is what a call's `?`-marked argument desugars to; the binding
 * is for the statements which follow this one and not for this one. A
 * mutable declaration (`let`) binds the name to a variable, which an
 * assignment (`VarSet`) may later give another value (or, if the declaration
 * is optional, `void`); any other declaration's binding never changes. Make
 * one with {@link VarDef.of}.
 *
 * As a value, it is the instance
 * `core.flan.ast.VarDef@1 { name, expr, optional?, mutable? }` (see the
 * manual's page on Flan AST types), whose `name` is a `symbol`, and whose
 * `optional` and `mutable`, each the `boolean` `true`, are there only for an
 * optional declaration and a mutable one; the getter {@link #name} gives the
 * name as a plain JS string, as {@link VarDef.of} takes it.
 */
export class VarDef extends FabricInstance {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {string} The name, which may be any string. */
  #name;

  /** @type {FlanExpression} The expression whose value the name is bound to. */
  #expr;

  /** @type {boolean} Whether the name may be bound to `void`. */
  #optional;

  /** @type {boolean} Whether the declaration is mutable (`let`). */
  #mutable;

  /**
   * Constructs an instance. Use {@link VarDef.of} rather than calling
   * this directly.
   *
   * @param {string} name The name.
   * @param {FlanExpression} expr The expression.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {boolean} [optional] Whether the name may be bound to `void`
   *   (`false` by default).
   * @param {boolean} [mutable] Whether the declaration is mutable, a `let`
   *   (`false` by default, a `const`).
   */
  constructor(name, expr, span = null, optional = false, mutable = false) {
    if (typeof name !== 'string') {
      throw FabrivalArgumentError.mustBe('name', 'string');
    } else if (!AstPayload.isExpression(expr)) {
      throw FabrivalArgumentError.mustBe('expr', AstPayload.EXPRESSION_TYPES);
    } else if (typeof optional !== 'boolean') {
      throw FabrivalArgumentError.mustBe('optional', 'boolean');
    } else if (typeof mutable !== 'boolean') {
      throw FabrivalArgumentError.mustBe('mutable', 'boolean');
    }

    const theSpan = AstPayload.spanOf(span);
    /** @type {Array<[string, *]>} */
    const fields  = [['expr', expr], ['name', AstPayload.symbol(name)]];

    if (mutable) {
      fields.push(['mutable', FabricBoolean.TRUE]);
    }

    if (optional) {
      fields.push(['optional', FabricBoolean.TRUE]);
    }

    super(VarDef.TAG, AstPayload.payload(fields, theSpan));

    this.#name = name;
    this.#expr     = expr;
    this.#optional = optional;
    this.#mutable  = mutable;
    this.#span     = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {FlanExpression} The expression. */
  get expr() {
    return this.#expr;
  }

  /** @returns {'varDef'} The kind of node this is. */
  get kind() {
    return 'varDef';
  }

  /**
   * @returns {boolean} Whether the declaration is mutable (`let`), binding
   * the name to a variable which an assignment may change.
   */
  get mutable() {
    return this.#mutable;
  }

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  /**
   * @returns {boolean} Whether the name may be bound to `void`, where the
   * expression produces `void`.
   */
  get optional() {
    return this.#optional;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /** @type {string} The word which begins a `const` declaration. */
  static KEYWORD = 'const';

  /** @type {string} The word which begins a mutable declaration. */
  static LET_KEYWORD = 'let';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('VarDef');

  /**
   * Makes an instance.
   *
   * @param {string} name The name.
   * @param {FlanExpression} expr The expression.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {boolean} [optional] Whether the name may be bound to `void`
   *   (`false` by default).
   * @param {boolean} [mutable] Whether the declaration is mutable, a `let`
   *   (`false` by default, a `const`).
   * @returns {VarDef} The instance.
   */
  static of(name, expr, span = null, optional = false, mutable = false) {
    return new VarDef(name, expr, span, optional, mutable);
  }

  static {
    Object.freeze(this);
  }
}
