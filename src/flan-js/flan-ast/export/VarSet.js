import { FabricBoolean, FabricPickle } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */

/**
 * An assignment, per the manual's page on declarations: a statement which gives
 * a variable (the binding a mutable declaration, `let`, makes) the value of an
 * expression. It holds the variable's name and the expression. The expression
 * must produce a value, unless the assignment is optional (`<name> = ?<expr>`),
 * which gives the variable `void` where the expression produces `void`, as only
 * a variable declared optional (`let ?<name>`) may hold. It is a statement, not
 * an expression: it has no value. Make one with {@link VarSet.of}.
 *
 * As a value, it is the pickle
 * `core.flan.ast.VarSet@1 { id, expr, opt? }` (see the manual's page on
 * Flan AST types), whose `id` is a `symbol`, and whose `opt`, the
 * `boolean` `true`, is there only for an optional assignment; the getter
 * {@link #id} gives the id as a plain JS string, as {@link VarSet.of}
 * takes it.
 */
export class VarSet extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {string} The id, which may be any string. */
  #id;

  /** @type {FlanExpression} The expression whose value is assigned. */
  #expr;

  /** @type {boolean} Whether the assignment may give the variable `void`. */
  #opt;

  /**
   * Constructs an instance. Use {@link VarSet.of} rather than calling
   * this directly.
   *
   * @param {string} id The id.
   * @param {FlanExpression} expr The expression.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {boolean} [opt] Whether the assignment may give the variable
   *   `void` (`false` by default).
   */
  constructor(id, expr, span = null, opt = false) {
    if (typeof id !== 'string') {
      throw FlanArgError.mustBe('id', 'string');
    } else if (!AstPayload.isExpression(expr)) {
      throw FlanArgError.mustBe('expr', AstPayload.EXPRESSION_TYPES);
    } else if (typeof opt !== 'boolean') {
      throw FlanArgError.mustBe('opt', 'boolean');
    }

    const theSpan = AstPayload.spanOf(span);
    /** @type {Array<[string, *]>} */
    const fields  = [['expr', expr], ['id', AstPayload.symbol(id)]];

    if (opt) {
      fields.push(['opt', FabricBoolean.TRUE]);
    }

    super(VarSet.TAG, AstPayload.payload(fields, theSpan));

    this.#id = id;
    this.#expr = expr;
    this.#opt  = opt;
    this.#span = theSpan;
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

  /** @returns {string} The id. */
  get id() {
    return this.#id;
  }

  /**
   * @returns {boolean} Whether the assignment may give the variable `void`,
   * where the expression produces `void`.
   */
  get opt() {
    return this.#opt;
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
   * Makes a pickle.
   *
   * @param {string} id The id.
   * @param {FlanExpression} expr The expression.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {boolean} [opt] Whether the assignment may give the variable
   *   `void` (`false` by default).
   * @returns {VarSet} The instance.
   */
  static of(id, expr, span = null, opt = false) {
    return new VarSet(id, expr, span, opt);
  }

  static {
    Object.freeze(this);
  }
}
