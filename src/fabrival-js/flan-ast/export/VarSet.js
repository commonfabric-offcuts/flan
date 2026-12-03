import { FabricBoolean, FabricInstance } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */

/**
 * An assignment, per the manual's Flan page: a statement which gives a
 * variable (the binding a mutable declaration, `let`, makes) the value of an
 * expression. It holds the variable's name and the expression. The
 * expression must produce a value, unless the assignment is optional
 * (`<name> = ?<expr>`), which gives the variable `void` where the expression
 * produces `void`, as only a variable declared optional (`let ?<name>`) may
 * hold. It is a statement, not an expression: it has no value. Make one with
 * {@link VarSet.of}.
 *
 * As a value, it is the instance
 * `core.flan.ast.VarSet@1 { name, expr, optional? }` (see the manual's page
 * on Flan AST types), whose `name` is a `symbol`, and whose `optional`, the
 * `boolean` `true`, is there only for an optional assignment; the getter
 * {@link #name} gives the name as a plain JS string, as {@link VarSet.of}
 * takes it.
 */
export class VarSet extends FabricInstance {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {string} The name, which may be any string. */
  #name;

  /** @type {FlanExpression} The expression whose value is assigned. */
  #expr;

  /** @type {boolean} Whether the assignment may give the variable `void`. */
  #optional;

  /**
   * Constructs an instance. Use {@link VarSet.of} rather than calling
   * this directly.
   *
   * @param {string} name The name.
   * @param {FlanExpression} expr The expression.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {boolean} [optional] Whether the assignment may give the variable
   *   `void` (`false` by default).
   */
  constructor(name, expr, span = null, optional = false) {
    if (typeof name !== 'string') {
      throw FabrivalArgumentError.mustBe('name', 'string');
    } else if (!AstPayload.isExpression(expr)) {
      throw FabrivalArgumentError.mustBe('expr', AstPayload.EXPRESSION_TYPES);
    } else if (typeof optional !== 'boolean') {
      throw FabrivalArgumentError.mustBe('optional', 'boolean');
    }

    const theSpan = AstPayload.spanOf(span);
    /** @type {Array<[string, *]>} */
    const fields  = [['expr', expr], ['name', AstPayload.symbol(name)]];

    if (optional) {
      fields.push(['optional', FabricBoolean.TRUE]);
    }

    super(VarSet.TAG, AstPayload.payload(fields, theSpan));

    this.#name     = name;
    this.#expr     = expr;
    this.#optional = optional;
    this.#span     = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {FlanExpression} The expression. */
  get expr() {
    return this.#expr;
  }

  /** @returns {'varSet'} The kind of node this is. */
  get kind() {
    return 'varSet';
  }

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  /**
   * @returns {boolean} Whether the assignment may give the variable `void`,
   * where the expression produces `void`.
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

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('VarSet');

  /**
   * Makes an instance.
   *
   * @param {string} name The name.
   * @param {FlanExpression} expr The expression.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {boolean} [optional] Whether the assignment may give the variable
   *   `void` (`false` by default).
   * @returns {VarSet} The instance.
   */
  static of(name, expr, span = null, optional = false) {
    return new VarSet(name, expr, span, optional);
  }

  static {
    Object.freeze(this);
  }
}
