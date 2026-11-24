import { FabricInstance } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Access').Access} Access */
/** @typedef {import('#x/Construction').Construction} Construction */
/** @typedef {import('#x/Literal').Literal} Literal */
/** @typedef {import('#x/VoidWrangler').VoidWrangler} VoidWrangler */
/** @typedef {import('#x/Variable').Variable} Variable */

/**
 * A parsed expression, per the manual's Flan page: a variable (an identifier
 * naming a binding in the environment), a literal (a value in Flan, which is
 * FVAL1's with the broad tag forms, and with no format prefix), a
 * construction (a compound literal with expressions, `void` entries, or
 * spread entries inside it), or a parenthesized expression; or an expression
 * followed by a getter call (`.<name>`), a method call
 * (`.<name>(<arguments>)`), a bracket form (`[<key>]`), or a call
 * (`(<arguments>)`), where the key and each argument are expressions; or a
 * prefix operator (`!`, `~`, `+`, or `-`) and the expression it applies to,
 * its operand (which is defined as a method call on the operand: `!a` is
 * `(a)."op !"()`); or a `void` wrangler, two or more of those with a `??`
 * between each and the next. An instance holds the first of those, the
 * grammar's `primary` (or, for a prefix operator, its operand), and
 * the {@link Access}es which follow it, in order, each applying to the value
 * of the expression before it, its receiver (for a prefix operator, the one
 * method call); or it holds a
 * {@link VoidWrangler} in the `primary`'s place, with nothing following it
 * (what follows an expression binds tighter than `??`, so anything applied
 * to a `void` wrangler is applied to it in parentheses, which makes it the
 * `primary` of another instance).
 *
 * An instance is data and does nothing itself: `FlanParser.parseExpression()`
 * makes one, `FlanRuntime.prepareExpression()` prepares one for evaluation,
 * and `FreeVariables.of()` gives the names the environment it is evaluated in
 * must bind. Make one directly with {@link Expression.of}.
 *
 * As a value, it is the instance
 * `core.flan.ast.Expression@1 { primary, accesses }` (see the manual's page on
 * Flan AST types).
 */
export class Expression extends FabricInstance {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * @type {Variable|Literal|Construction|Expression|VoidWrangler} The
   * `primary`: a variable, a literal, a construction, or a parenthesized
   * expression; or the `void` wrangler which this expression is.
   */
  #primary;

  /** @type {ReadonlyArray<Access>} What follows the `primary`, in order. */
  #accesses;

  /**
   * Constructs an instance. Use {@link Expression.of} (or
   * `FlanParser.parseExpression()`) rather than calling this directly.
   *
   * @param {Variable|Literal|Construction|Expression|VoidWrangler} primary
   *   The `primary`: a variable, a literal, a construction, or a
   *   parenthesized expression; or the `void` wrangler which the expression
   *   is.
   * @param {Array<Access>} accesses What follows it, in order: nothing, for
   *   a `void` wrangler.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(primary, accesses, span = null) {
    if (!Expression.#PRIMARY_KINDS.includes(primary?.kind)) {
      throw FabrivalArgumentError.mustBe('primary',
        'Variable, Literal, Construction, Expression, or VoidWrangler');
    } else if (!accesses.every((access) => access?.kind === 'access')) {
      throw FabrivalArgumentError.mustBe('accesses', 'Array<Access>');
    } else if ((primary.kind === 'voidWrangler') && (accesses.length !== 0)) {
      throw FabrivalArgumentError.mustBe(
        'accesses', 'empty for a VoidWrangler');
    }

    const theAccesses = Object.freeze([...accesses]);
    const theSpan     = AstPayload.spanOf(span);

    super(Expression.TAG, AstPayload.payload([
      ['accesses', AstPayload.array(theAccesses)],
      ['primary',  primary]
    ], theSpan));

    this.#primary  = primary;
    this.#accesses = theAccesses;
    this.#span     = theSpan;
  }

  //
  // Instance members
  //

  /**
   * @returns {number} The number of getter calls, method calls, bracket forms,
   * and calls which follow the `primary`.
   */
  get accessCount() {
    return this.#accesses.length;
  }

  /**
   * @returns {ReadonlyArray<Access>} The getter calls, method calls, bracket
   * forms, and calls which follow the `primary`, in order; frozen.
   */
  get accesses() {
    return this.#accesses;
  }

  /** @returns {'expression'} The kind of node this is. */
  get kind() {
    return 'expression';
  }

  /**
   * @returns {Variable|Literal|Construction|Expression|VoidWrangler} The
   * `primary`: a variable, a literal, a construction, or a parenthesized
   * expression; or the `void` wrangler which this expression is.
   */
  get primary() {
    return this.#primary;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Expression');

  /** @type {ReadonlyArray<string>} The kinds of node a `primary` may be. */
  static #PRIMARY_KINDS = Object.freeze(
    ['variable', 'literal', 'construction', 'expression', 'voidWrangler']);

  /**
   * Makes an instance.
   *
   * @param {Variable|Literal|Construction|Expression|VoidWrangler} primary
   *   The `primary`.
   * @param {Array<Access>} accesses What follows it, in order.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {Expression} The instance.
   */
  static of(primary, accesses, span = null) {
    return new Expression(primary, accesses, span);
  }

  static {
    Object.freeze(this);
  }
}
