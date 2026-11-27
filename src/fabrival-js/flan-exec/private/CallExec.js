import { BaseFabricValue } from '@this/data-model';
import { FabrivalRuntimeError } from '@this/error';
import { Call } from '@this/flan-ast';
import { IdentifierUtil, StringUtil } from '@this/util';

import { Evaluation } from '#p/Evaluation';
import { LiteralExec } from '#p/LiteralExec';
import { SpreadExec } from '#p/SpreadExec';

/** @typedef {import('@this/data-model').FabricArray} FabricArray */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * @typedef {ExpressionExec|SpreadExec} ArgumentExec
 * An argument, translated.
 */

/**
 * The executable form of a `Call`: what calling a method does. The target is
 * evaluated, then each argument, left to right, and then the method is looked
 * up on the target's value, the receiver, as its member named `_model_` and
 * then the method's name: this is the one place where a method's name
 * becomes a member's (see `BaseFabricValue`), and the one place, with the
 * other internal objects `Translator` makes, that reads such a member on a
 * value other than `this`. A value's class defines exactly the members for
 * the methods its type has, so a method whose member the receiver lacks is a
 * runtime error, in the words of the form the method name is the sugar for
 * (a getter call, the bracket form, a call, or a method call); and the value
 * classes do the rest of the checking and throw the other runtime errors.
 * One of the internal objects that `Translator` makes from a parsed program
 * or expression.
 */
export class CallExec {
  /** @type {ExpressionExec} The target, translated. */
  #target;

  /** @type {string} The name of the method. */
  #name;

  /**
   * @type {string} The form the method name is the sugar for: `getter`,
   * `bracket`, `call`, or `method`.
   */
  #form;

  /**
   * @type {string} The name of the member which is that method in a value's
   * model protocol.
   */
  #member;

  /** @type {ReadonlyArray<ArgumentExec>} The arguments, translated. */
  #args;

  /**
   * @type {?ReadonlyArray<BaseFabricValue>} The values of the arguments, if
   * every argument is a literal (or there are none), which are then the same
   * every time; otherwise `null`.
   */
  #literalValues;

  /** @type {boolean} Whether any argument is a spread. */
  #hasSpread;

  /** @type {string} What an argument's value is for, as an error says. */
  #argumentUse;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {ExpressionExec} target The target, translated.
   * @param {string} name The name of the method.
   * @param {Array<ArgumentExec>} args The arguments, translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   */
  constructor(target, name, args, span) {
    const form = CallExec.#formOf(name);

    this.#target        = target;
    this.#name          = name;
    this.#form          = form;
    this.#member        = `${CallExec.#MEMBER_PREFIX}${name}`;
    this.#args          = Object.freeze([...args]);
    this.#literalValues = args.every((arg) => arg instanceof LiteralExec)
      ? Object.freeze(args.map((arg) => /** @type {LiteralExec} */ (arg).value))
      : null;
    this.#hasSpread     = args.some((arg) => arg instanceof SpreadExec);
    this.#argumentUse   =
      Evaluation.withArticle(CallExec.#ARGUMENT_NAMES[form]);
    this.#span          = span;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {?FlanSpan} The span an error about this call carries, or `null`
   * if it has none.
   */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates this call in the given environment. The receiver's member for
   * the method must exist, and the argument count must match the member's
   * declared arity (or be within it and the optional arguments its class
   * declares for it), except for a method which takes any number of
   * arguments (`BaseFabricValue.isVariadic()`), as `op ()` and the
   * intrinsics object's `array` do. With spreads among the arguments,
   * the count is that of the arguments they stand for, which we compare with
   * the arity before placing any spread's elements, so that an array of any
   * length costs no more than a short one when the count is wrong. A runtime
   * error carries the span of the innermost node which has one (see
   * `FabrivalRuntimeError.withSpan()`): of the target or an argument if one of
   * those failed; of the argument the method rejected, if the method's error
   * says which (`FabrivalRuntimeError#argument`); and otherwise this call's.
   *
   * @param {Environment} env The environment.
   * @returns {?BaseFabricValue} The result, or `null` if the method produces
   *   no value.
   * @throws {FabrivalRuntimeError} Thrown if the target or an argument fails,
   *   the target produces no value, the receiver lacks the method, the count
   *   is wrong, or the method fails.
   */
  evaluateElseNull(env) {
    /** @type {?ReadonlyArray<BaseFabricValue>} */
    let args = null;

    try {
      const receiver = this.#target.evaluateElseNull(env);

      if (receiver === null) {
        // The target produced no value, so there is no receiver.
        throw FabrivalRuntimeError.noValueFor(
          `the receiver of a ${CallExec.#FORM_NAMES[this.#form]}`);
      }

      args = this.#argValues(env);

      const method = /** @type {*} */ (receiver)[this.#member];

      // Every member of the model protocol is a method.
      if (typeof method !== 'function') {
        throw this.#missingMethod(receiver);
      }

      const hasSpread = this.#hasSpread;

      if (!BaseFabricValue.isVariadic(method)) {
        const arity    = method.length;
        const optional = BaseFabricValue.optionalArgumentsOf(method);
        const count    = hasSpread ? this.#spreadCount(args) : args.length;

        if ((count < arity) || (count > (arity + optional))) {
          const name = CallExec.#nameText(this.#name);

          throw (optional === 0)
            ? FabrivalRuntimeError.methodArgumentCount(name, arity, count)
            : FabrivalRuntimeError.methodArgumentCountRange(
              name, arity, arity + optional, count);
        }
      }

      return method.apply(receiver,
        hasSpread ? this.#spreadValues(args) : args);
    } catch (e) {
      throw FabrivalRuntimeError.withSpan(e, this.#spanFor(e, args));
    }
  }

  /**
   * Gets the values of the arguments, evaluated left to right. A spread's
   * value is its array, in the spread's place; see {@link #spreadCount} and
   * {@link #spreadValues}.
   *
   * @param {Environment} env The environment.
   * @returns {ReadonlyArray<BaseFabricValue>} The values.
   */
  #argValues(env) {
    const literalValues = this.#literalValues;

    if (literalValues !== null) {
      return literalValues;
    }

    const use = this.#argumentUse;

    return this.#args.map((arg) => ((arg instanceof SpreadExec)
      ? arg.evaluate(env)
      : Evaluation.valueOf(arg, env, use)));
  }

  /**
   * Gets the span an error which arose in this call is to carry, if it has
   * none yet: the span of the argument the method rejected, if the error is
   * about one of this call's arguments and that argument has a span, and
   * otherwise this call's. With spreads among the arguments, an argument's
   * position counts each spread's elements, and the span is the spread's.
   *
   * @param {*} error The error.
   * @param {?ReadonlyArray<BaseFabricValue>} values The values of the
   *   arguments, as {@link #argValues} gives them, or `null` if they were
   *   not all evaluated.
   * @returns {?FlanSpan} The span.
   */
  #spanFor(error, values) {
    const argument = (error instanceof FabrivalRuntimeError)
      ? error.argument
      : null;

    if ((argument === null) || (argument.method !== this.#name)
        || (values === null)) {
      return this.#span;
    }

    const args  = this.#args;
    let   index = argument.index - 1;

    for (let i = 0; i < args.length; i++) {
      const width = (args[i] instanceof SpreadExec)
        ? /** @type {FabricArray} */ (values[i]).length
        : 1;

      if (index < width) {
        return args[i].span ?? this.#span;
      }

      index -= width;
    }

    return this.#span;
  }

  /**
   * Makes the error for calling the method on a receiver whose type lacks
   * it, in the words of the form the method name is the sugar for.
   *
   * @param {BaseFabricValue} value The receiver.
   * @returns {FabrivalRuntimeError} The error.
   */
  #missingMethod(value) {
    const typeName = value.typeName;
    const form     = this.#form;
    const name     = (form === 'getter')
      ? this.#name.slice(Call.GETTER_PREFIX.length)
      : this.#name;

    if (typeName === 'object') {
      // Which methods an object has is a matter of the object, not of its
      // type, so we name the object and the method it lacks.
      return FabrivalRuntimeError.objectLacksMethod(
        form, /** @type {*} */ (value).name,
        ((form === 'getter') || (form === 'method'))
          ? CallExec.#nameText(name)
          : null);
    }

    switch (form) {
      case 'getter': {
        return FabrivalRuntimeError.unsupportedGetter(
          CallExec.#nameText(name), typeName);
      }

      case 'bracket': {
        return FabrivalRuntimeError.notIndexable(typeName);
      }

      case 'call': {
        return FabrivalRuntimeError.notCallable(typeName);
      }

      default: {
        return FabrivalRuntimeError.unsupportedMethod(
          CallExec.#nameText(name), typeName);
      }
    }
  }

  /**
   * Gets the count of the arguments that the values of this instance's
   * arguments, as {@link #argValues} gives them, stand for: one for each
   * argument, except that a spread stands for its array's elements.
   *
   * @param {ReadonlyArray<BaseFabricValue>} values The values.
   * @returns {number} The count.
   */
  #spreadCount(values) {
    const args  = this.#args;
    let   count = 0;

    for (let i = 0; i < args.length; i++) {
      count += (args[i] instanceof SpreadExec)
        ? /** @type {FabricArray} */ (values[i]).length
        : 1;
    }

    return count;
  }

  /**
   * Gets the arguments that the values of this instance's arguments, as
   * {@link #argValues} gives them, stand for: each value in order, with each
   * spread's array's elements in its place.
   *
   * @param {ReadonlyArray<BaseFabricValue>} values The values.
   * @returns {Array<BaseFabricValue>} The arguments.
   */
  #spreadValues(values) {
    const args   = this.#args;
    const result = [];

    for (let i = 0; i < args.length; i++) {
      if (!(args[i] instanceof SpreadExec)) {
        result.push(values[i]);
        continue;
      }

      // A spread among arguments has no holes (see `SpreadExec`).
      const items = /** @type {FabricArray} */ (values[i]).items();

      while (items.next()) {
        result.push(/** @type {BaseFabricValue} */ (items.element));
      }
    }

    return result;
  }

  //
  // Static members
  //

  /**
   * @type {Readonly<Record<string, string>>} For each form, what one of its
   * arguments is called in an error message.
   */
  static #ARGUMENT_NAMES = Object.freeze({
    getter:  'method argument',
    bracket: 'bracket key',
    call:    'call argument',
    method:  'method argument'
  });

  /**
   * @type {Readonly<Record<string, string>>} For each form, its name in an
   * error message.
   */
  static #FORM_NAMES = Object.freeze({
    getter:  'getter call',
    bracket: 'bracket form',
    call:    'call',
    method:  'method call'
  });

  /**
   * @type {string} What the name of a member of a value's model protocol
   * begins with, before the method's name (see `BaseFabricValue`). This is
   * the one place where a method's name becomes a member's.
   */
  static #MEMBER_PREFIX = '_model_';

  /**
   * Gets the form a method name is the sugar for: `bracket` for `op []`,
   * `call` for `op ()`, `getter` for a name beginning `get `, and `method`
   * for any other.
   *
   * @param {string} name The method name.
   * @returns {string} The form.
   */
  static #formOf(name) {
    if (name === Call.BRACKET_METHOD) {
      return 'bracket';
    } else if (name === Call.CALL_METHOD) {
      return 'call';
    } else if (name.startsWith(Call.GETTER_PREFIX)) {
      return 'getter';
    }

    return 'method';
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
