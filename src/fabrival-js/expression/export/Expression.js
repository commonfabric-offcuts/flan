import { BaseFabricValue } from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { IdentifierUtil, StringUtil } from '@this/util';

import { Access } from '#p/Access';
import { Construction } from '#p/Construction';
import { Variable } from '#p/Variable';
import { VoidWrangler } from '#p/VoidWrangler';
import { Environment } from '#x/Environment';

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
 * Evaluate it in an {@link Environment} with {@link #evaluate};
 * {@link #freeVariables} gives the names that environment must bind.
 */
export class Expression {
  /**
   * @type {Variable|BaseFabricValue|Construction|Expression|VoidWrangler} The
   * `primary`: a variable, a literal, a construction, or a parenthesized
   * expression; or the `void` wrangler which this expression is.
   */
  #primary;

  /** @type {ReadonlyArray<Access>} What follows the `primary`, in order. */
  #accesses;

  /**
   * Constructs an instance. Use `FlanParser.parseExpression()` rather than
   * calling this directly.
   *
   * @param {Variable|BaseFabricValue|Construction|Expression|VoidWrangler}
   *   primary The `primary`: a variable, a literal, a construction, or a
   *   parenthesized expression; or the `void` wrangler which the expression
   *   is.
   * @param {Array<Access>} accesses What follows it, in order: nothing, for
   *   a `void` wrangler.
   */
  constructor(primary, accesses) {
    if (!(primary instanceof Variable) && !(primary instanceof BaseFabricValue)
        && !(primary instanceof Construction)
        && !(primary instanceof Expression)
        && !(primary instanceof VoidWrangler)) {
      throw FabrivalArgumentError.mustBe('primary',
        'Variable, BaseFabricValue, Construction, Expression, or VoidWrangler');
    } else if (!accesses.every((access) => access instanceof Access)) {
      throw FabrivalArgumentError.mustBe('accesses', 'Array<Access>');
    } else if ((primary instanceof VoidWrangler) && (accesses.length !== 0)) {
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
   * @returns {Variable|BaseFabricValue|Construction|Expression|VoidWrangler}
   * The `primary`: a variable, a literal, a construction, or a parenthesized
   * expression; or the `void` wrangler which this expression is.
   */
  get primary() {
    return this.#primary;
  }

  /**
   * @returns {ReadonlyArray<string>} The names of the variables this expression
   * refers to, directly, inside parentheses, inside a construction, in
   * arguments (a method call's or a call's arguments, or a bracket form's
   * key), or in a `void` wrangler, each once, in order of first appearance;
   * frozen. The environment
   * it is evaluated in must bind them all.
   */
  get freeVariables() {
    const primary = this.#primary;
    const names   = new Set();

    if (primary instanceof Variable) {
      names.add(primary.name);
    } else if (!(primary instanceof BaseFabricValue)) {
      for (const name of primary.freeVariables) {
        names.add(name);
      }
    }

    for (const access of this.#accesses) {
      for (const name of access.freeVariables) {
        names.add(name);
      }
    }

    return (names.size === 0)
      ? Expression.#NO_VARIABLES
      : Object.freeze([...names]);
  }

  /**
   * @returns {number} The number of getter calls, method calls, bracket forms,
   * and calls which follow the `primary`.
   */
  get accessCount() {
    return this.#accesses.length;
  }

  /**
   * Evaluates this expression in the given environment: the `primary`
   * evaluates to the value bound to its name (a variable), to itself (a
   * literal), to the value it builds (a construction, whose parts are
   * evaluated in the same environment), or to its own result (a
   * parenthesized expression), and what follows it is applied to that in
   * order, each to the result of the one before, its receiver. (A `void`
   * wrangler in the `primary`'s place evaluates as {@link VoidWrangler}
   * says, and nothing follows it.) Each of
   * those is a call of a method of the receiver: a method call, of the
   * method it names, with its arguments; a getter call `.<name>`, of the
   * method `get <name>` with no arguments; a bracket form, of the method
   * `op []` with the key as its one argument; and a call, of the method
   * `op ()` with its arguments. The arguments (any that is not a value) are
   * evaluated first, left to right, in the same environment, and then the
   * method is looked up, as the receiver's member named `_model_` and then
   * the method's name, and called. A value's class defines exactly the
   * members for the methods its type has, so a method whose member the
   * receiver lacks is a runtime error here, which each form reports in its
   * own words; and the value classes do the rest of the checking and throw
   * the other runtime errors. This method also checks a method's argument
   * count (against the member's declared arity; the method `op ()` checks
   * its own) and reports which getter call, method call, bracket form, or call
   * failed.
   *
   * An expression may produce no value, as a call of a method or a function
   * which produces none does. This method is for a caller which accepts
   * that, as the top level of a program does; {@link #evaluate} is for one
   * which requires a value.
   *
   * @param {Environment} env The environment, which must bind every name in
   *   {@link #freeVariables}.
   * @returns {?BaseFabricValue} The result, or `null` if the expression
   *   produces no value.
   * @throws {FabrivalRuntimeError} Thrown if a variable is unbound or
   *   anything which follows the `primary` cannot be applied.
   */
  evaluateElseNull(env) {
    if (!(env instanceof Environment)) {
      throw FabrivalArgumentError.mustBe('env', 'Environment');
    }

    const primary = this.#primary;
    let   current;

    if (primary instanceof Variable) {
      current = env.lookup(primary.name);
    } else if (primary instanceof BaseFabricValue) {
      current = primary;
    } else {
      // A construction always builds a value; a parenthesized expression
      // produces what the expression in it does, which may be none, and so
      // does a `void` wrangler.
      current = (primary instanceof Construction)
        ? primary.evaluate(env)
        : primary.evaluateElseNull(env);
    }

    for (const access of this.#accesses) {
      try {
        if (current === null) {
          // What came before produced no value, so there is no receiver.
          throw FabrivalRuntimeError.noValueFor(
            `the receiver of a ${access.kindName}`);
        }

        current = Expression.#applyAccess(current, access, env);
      } catch (e) {
        if (e instanceof FabrivalRuntimeError) {
          throw FabrivalRuntimeError.inAccess(
            access.kindName, access.text, e);
        }
        throw e;
      }
    }

    return current;
  }

  /**
   * Evaluates this expression in the given environment, as
   * {@link #evaluateElseNull} does, for its value: an expression which
   * produces no value is a runtime error here.
   *
   * @param {Environment} env The environment, which must bind every name in
   *   {@link #freeVariables}.
   * @returns {BaseFabricValue} The result.
   * @throws {FabrivalRuntimeError} Thrown as {@link #evaluateElseNull} does,
   *   and if the expression produces no value.
   */
  evaluate(env) {
    const result = this.evaluateElseNull(env);

    if (result === null) {
      throw FabrivalRuntimeError.noValueFor('a result');
    }

    return result;
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} Empty, for {@link #freeVariables}. */
  static #NO_VARIABLES = Object.freeze([]);

  /**
   * Applies a getter call, a method call, a bracket form, or a call to a
   * value, its receiver: calls the method which the form calls, with the
   * values of the form's arguments. The receiver's member for the method
   * must exist, and the argument count must match the member's declared
   * arity (or be within it and the optional arguments its class declares
   * for it), except for the method `op ()`, which takes any number of
   * arguments and checks the count itself. With spreads among the
   * arguments, the count is that of the arguments they stand for, which we
   * compare with the arity before placing any spread's elements, so that an
   * array of any length costs no more than a short one when the count is
   * wrong.
   *
   * @param {BaseFabricValue} value The receiver.
   * @param {Access} access What to apply.
   * @param {Environment} env The environment, for the arguments.
   * @returns {?BaseFabricValue} The result, or `null` for no value.
   */
  static #applyAccess(value, access, env) {
    const args   = access.argValues(env);
    const method = value[access.member];

    // Every member of the model protocol is a method.
    if (typeof method !== 'function') {
      throw Expression.#missingMethod(value, access);
    }

    const hasSpread = access.hasSpread;

    if (!access.isVariadic) {
      const arity    = method.length;
      const optional = BaseFabricValue.optionalArgumentsOf(method);
      const count    = hasSpread ? access.spreadCount(args) : args.length;

      if ((count < arity) || (count > (arity + optional))) {
        const name = Expression.#nameText(access.methodName);

        throw (optional === 0)
          ? FabrivalRuntimeError.methodArgumentCount(name, arity, count)
          : FabrivalRuntimeError.methodArgumentCountRange(
            name, arity, arity + optional, count);
      }
    }

    return method.apply(value, hasSpread ? access.spreadValues(args) : args);
  }

  /**
   * Makes the error for applying a form to a receiver whose type lacks the
   * method the form calls, in the words of the form.
   *
   * @param {BaseFabricValue} value The receiver.
   * @param {Access} access What was applied.
   * @returns {FabrivalRuntimeError} The error.
   */
  static #missingMethod(value, access) {
    const typeName = value.typeName;

    if (typeName === 'object') {
      // Which methods an object has is a matter of the object, not of its
      // type, so we name the object and the method it lacks.
      return FabrivalRuntimeError.objectLacksMethod(
        access.kind, /** @type {*} */ (value).name,
        ((access.kind === 'getter') || (access.kind === 'method'))
          ? Expression.#nameText(access.name)
          : null);
    }

    switch (access.kind) {
      case 'getter': {
        return FabrivalRuntimeError.unsupportedGetter(
          Expression.#nameText(access.name), typeName);
      }

      case 'bracket': {
        return FabrivalRuntimeError.notIndexable(typeName);
      }

      case 'call': {
        return FabrivalRuntimeError.notCallable(typeName);
      }

      default: {
        return FabrivalRuntimeError.unsupportedMethod(
          Expression.#nameText(access.name), typeName);
      }
    }
  }

  /**
   * Gets the text of a method name, or of the name in a getter call, as an
   * error message writes it: as is for an identifier, otherwise as the string
   * literal that denotes it.
   *
   * @param {string} name The name.
   * @returns {string} The text.
   */
  static #nameText(name) {
    return IdentifierUtil.isIdentifier(name)
      ? name
      : `"${StringUtil.escapeContent(name)}"`;
  }

  static {
    Object.freeze(this);
  }
}
