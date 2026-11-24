import { FabrivalArgumentError } from '@this/error';

/** @typedef {import('#p/Access').Access} Access */
/** @typedef {import('#p/Construction').Construction} Construction */
/** @typedef {import('#p/Literal').Literal} Literal */
/** @typedef {import('#p/VoidWrangler').VoidWrangler} VoidWrangler */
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
 */
export class Expression {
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
   */
  constructor(primary, accesses) {
    if (!Expression.#PRIMARY_KINDS.includes(primary?.kind)) {
      throw FabrivalArgumentError.mustBe('primary',
        'Variable, Literal, Construction, Expression, or VoidWrangler');
    } else if (!accesses.every((access) => access?.kind === 'access')) {
      throw FabrivalArgumentError.mustBe('accesses', 'Array<Access>');
    } else if ((primary.kind === 'voidWrangler') && (accesses.length !== 0)) {
      throw FabrivalArgumentError.mustBe(
        'accesses', 'empty for a VoidWrangler');
    }

    this.#primary  = primary;
    this.#accesses = Object.freeze([...accesses]);
    Object.freeze(this);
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

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} The kinds of node a `primary` may be. */
  static #PRIMARY_KINDS = Object.freeze(
    ['variable', 'literal', 'construction', 'expression', 'voidWrangler']);

  /**
   * Makes an instance.
   *
   * @param {Variable|Literal|Construction|Expression|VoidWrangler} primary
   *   The `primary`.
   * @param {Array<Access>} accesses What follows it, in order.
   * @returns {Expression} The instance.
   */
  static of(primary, accesses) {
    return new Expression(primary, accesses);
  }

  static {
    Object.freeze(this);
  }
}
