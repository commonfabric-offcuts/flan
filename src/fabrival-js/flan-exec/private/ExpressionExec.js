import { FabrivalRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/AccessExec').AccessExec} AccessExec */
/**
 * @typedef {import('#p/ConstructionExec').ConstructionExec} ConstructionExec
 */
/** @typedef {import('#p/LiteralExec').LiteralExec} LiteralExec */
/** @typedef {import('#p/VariableExec').VariableExec} VariableExec */
/**
 * @typedef {import('#p/VoidWranglerExec').VoidWranglerExec} VoidWranglerExec
 */
/** @typedef {import('#x/Environment').Environment} Environment */
/**
 * @typedef {{ path: string, start: number, length: number }} FlanSpan A
 * node's span (see the manual's page on Flan AST types).
 */

/**
 * @typedef {VariableExec|LiteralExec|ConstructionExec|ExpressionExec
 *   |VoidWranglerExec} PrimaryExec
 * An expression's `primary`, translated.
 */

/**
 * The executable form of an `Expression`: what evaluating an expression does.
 * The `primary` evaluates to the value bound to its name (a variable), to
 * its value (a literal), to the value it builds (a construction, whose parts
 * are evaluated in the same environment), or to its own result (a
 * parenthesized expression, or the `void` wrangler which the expression is),
 * and what follows it is applied to that in order, each to the result of the
 * one before, its receiver, as a call of a method of the receiver (see
 * `AccessExec`). A value's class defines exactly the members for the methods
 * its type has, so a method whose member the receiver lacks is a runtime
 * error, which each form reports in its own words; and the value classes do
 * the rest of the checking and throw the other runtime errors. One of the
 * internal objects that `Translator` makes from a parsed expression.
 */
export class ExpressionExec {
  /** @type {PrimaryExec} The `primary`, translated. */
  #primary;

  /** @type {ReadonlyArray<AccessExec>} What follows it, translated. */
  #accesses;

  /** @type {?FlanSpan} The node's span, or `null` if it has none. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {PrimaryExec} primary The `primary`, translated.
   * @param {Array<AccessExec>} accesses What follows it, translated, in
   *   order.
   * @param {?FlanSpan} span The expression's span, or `null` if it has
   *   none.
   */
  constructor(primary, accesses, span) {
    this.#primary  = primary;
    this.#accesses = Object.freeze([...accesses]);
    this.#span     = span;
    Object.freeze(this);
  }

  /**
   * Evaluates this expression in the given environment, for its value: an
   * expression which produces no value is a runtime error here.
   *
   * @param {Environment} env The environment.
   * @returns {BaseFabricValue} The result.
   * @throws {FabrivalRuntimeError} Thrown as {@link #evaluateElseNull} does,
   *   and if the expression produces no value.
   */
  evaluate(env) {
    const result = this.evaluateElseNull(env);

    if (result === null) {
      throw FabrivalRuntimeError.withSpan(
        FabrivalRuntimeError.noValueFor('a result'), this.#span);
    }

    return result;
  }

  /**
   * Evaluates this expression in the given environment. An expression may
   * produce no value, as a call of a method or a function which produces none
   * does; this method is for a caller which accepts that, as the top level of
   * a program does, and {@link #evaluate} is for one which requires a value.
   * A runtime error carries the span of the getter call, method call,
   * bracket form, or call which failed, or else this expression's span, if
   * it does not have one already (see `FabrivalRuntimeError.withSpan()`).
   *
   * @param {Environment} env The environment.
   * @returns {?BaseFabricValue} The result, or `null` if the expression
   *   produces no value.
   * @throws {FabrivalRuntimeError} Thrown if a variable is unbound or
   *   anything which follows the `primary` cannot be applied.
   */
  evaluateElseNull(env) {
    try {
      // A construction always builds a value; a parenthesized expression
      // produces what the expression in it does, which may be none, and so
      // does a `void` wrangler.
      let current = this.#primary.evaluateElseNull(env);

      for (const access of this.#accesses) {
        try {
          if (current === null) {
            // What came before produced no value, so there is no receiver.
            throw FabrivalRuntimeError.noValueFor(
              `the receiver of a ${access.formName}`);
          }

          current = access.applyTo(current, env);
        } catch (e) {
          throw FabrivalRuntimeError.withSpan(e, access.span);
        }
      }

      return current;
    } catch (e) {
      throw FabrivalRuntimeError.withSpan(e, this.#span);
    }
  }

  static {
    Object.freeze(this);
  }
}
