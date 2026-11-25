import { BaseFabricValue } from '@this/data-model';
import { FabrivalRuntimeError } from '@this/error';
import { Access } from '@this/flan-ast';
import { IdentifierUtil, StringUtil } from '@this/util';

import { SpreadExec } from '#p/SpreadExec';

/** @typedef {import('@this/data-model').FabricArray} FabricArray */
/**
 * @typedef {{ path?: string, start?: number, length?: number }} FlanSpan A
 * node's span (see the manual's page on Flan AST types).
 */

/**
 * @typedef {import('#p/ConstructionExec').ConstructionExec} ConstructionExec
 */
/** @typedef {import('#p/LiteralExec').LiteralExec} LiteralExec */
/** @typedef {import('#p/PartExec').PartExec} PartExec */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * @typedef {LiteralExec|ConstructionExec|PartExec|SpreadExec} ArgumentExec
 * An argument, translated.
 */

/**
 * The executable form of an `Access`: what applying a getter call, a method
 * call, a bracket form, or a call to a value, its receiver, does, which is to
 * call the method the form calls, with the values of the form's arguments.
 * The method is looked up as the receiver's member named `_model_` and then
 * the method's name: this is the one place where a method's name becomes a
 * member's (see `BaseFabricValue`), and the one place, with the other
 * internal objects `Translator` makes, that reads such a member on a value
 * other than `this`.
 */
export class AccessExec {
  /** @type {string} The form, one of `Access.FORMS`. */
  #form;

  /** @type {?FlanSpan} The access's span, or `null` if it has none. */
  #span;

  /** @type {?string} For a getter call and a method call, the name. */
  #name;

  /** @type {string} The name of the method this calls. */
  #methodName;

  /**
   * @type {string} The name of the member which is that method in a value's
   * model protocol.
   */
  #member;

  /**
   * @type {boolean} Whether the method takes any number of arguments, as
   * `Access.CALL_METHOD` alone does.
   */
  #isVariadic;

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

  /**
   * Constructs an instance.
   *
   * @param {Access} access The access.
   * @param {Array<ArgumentExec>} args Its arguments (for the bracket form, its
   *   key, as the one argument), translated; none for a getter call.
   * @param {?FlanSpan} [span] The span to report errors with: the node's
   *   own by default, which translation gives in its place with any path it
   *   inherits filled in.
   */
  constructor(access, args, span = access.span) {
    const form       = access.form;
    const isNamed    = (form === 'getter') || (form === 'method');
    const methodName = access.methodName;

    this.#form          = form;
    this.#span          = span;
    this.#name          = isNamed ? access.name : null;
    this.#methodName    = methodName;
    this.#member        = `${AccessExec.#MEMBER_PREFIX}${methodName}`;
    this.#isVariadic    = (methodName === Access.CALL_METHOD);
    this.#args          = Object.freeze([...args]);
    this.#literalValues = access.argsAreLiterals
      ? Object.freeze(args.map((arg) =>
        /** @type {LiteralExec} */ (arg).value))
      : null;
    this.#hasSpread     = access.hasSpread;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {string} What this is, in the words an error message uses:
   * `getter call`, `bracket form`, `call`, or `method call`.
   */
  get formName() {
    return AccessExec.#FORM_NAMES[this.#form];
  }

  /**
   * @returns {?FlanSpan} The access's span, which an error in applying it
   * carries, or `null` if it has none.
   */
  get span() {
    return this.#span;
  }

  /**
   * Applies this to a value, its receiver: calls the method which the form
   * calls, with the values of the form's arguments, evaluated in the given
   * environment, left to right, before the method is looked up. The
   * receiver's member for the method must exist, and the argument count must
   * match the member's declared arity (or be within it and the optional
   * arguments its class declares for it), except for the method `op ()`,
   * which takes any number of arguments and checks the count itself. With
   * spreads among the arguments, the count is that of the arguments they
   * stand for, which we compare with the arity before placing any spread's
   * elements, so that an array of any length costs no more than a short one
   * when the count is wrong.
   *
   * @param {BaseFabricValue} value The receiver.
   * @param {Environment} env The environment, for the arguments.
   * @returns {?BaseFabricValue} The result, or `null` for no value.
   * @throws {FabrivalRuntimeError} Thrown if an argument fails, the receiver
   *   lacks the method, the count is wrong, or the method fails.
   */
  applyTo(value, env) {
    const args   = this.#argValues(env);
    const method = /** @type {*} */ (value)[this.#member];

    // Every member of the model protocol is a method.
    if (typeof method !== 'function') {
      throw this.#missingMethod(value);
    }

    const hasSpread = this.#hasSpread;

    if (!this.#isVariadic) {
      const arity    = method.length;
      const optional = BaseFabricValue.optionalArgumentsOf(method);
      const count    = hasSpread ? this.#spreadCount(args) : args.length;

      if ((count < arity) || (count > (arity + optional))) {
        const name = AccessExec.#nameText(this.#methodName);

        throw (optional === 0)
          ? FabrivalRuntimeError.methodArgumentCount(name, arity, count)
          : FabrivalRuntimeError.methodArgumentCountRange(
            name, arity, arity + optional, count);
      }
    }

    return method.apply(value, hasSpread ? this.#spreadValues(args) : args);
  }

  /**
   * Gets the values of the arguments of the method this calls, for applying
   * it: none for a getter call, and otherwise each argument's value,
   * evaluated left to right. A spread's value is its array, in the spread's
   * place; see {@link #spreadCount} and {@link #spreadValues}.
   *
   * @param {Environment} env The environment the whole expression is
   *   evaluated in.
   * @returns {ReadonlyArray<BaseFabricValue>} The values.
   */
  #argValues(env) {
    return this.#literalValues
      ?? this.#args.map((arg) => arg.evaluate(env));
  }

  /**
   * Makes the error for applying this to a receiver whose type lacks the
   * method this calls, in the words of the form.
   *
   * @param {BaseFabricValue} value The receiver.
   * @returns {FabrivalRuntimeError} The error.
   */
  #missingMethod(value) {
    const typeName = value.typeName;
    const form     = this.#form;
    const name     = this.#name;

    if (typeName === 'object') {
      // Which methods an object has is a matter of the object, not of its
      // type, so we name the object and the method it lacks.
      return FabrivalRuntimeError.objectLacksMethod(
        form, /** @type {*} */ (value).name,
        (name !== null) ? AccessExec.#nameText(name) : null);
    }

    switch (form) {
      case 'getter': {
        return FabrivalRuntimeError.unsupportedGetter(
          AccessExec.#nameText(/** @type {string} */ (name)), typeName);
      }

      case 'bracket': {
        return FabrivalRuntimeError.notIndexable(typeName);
      }

      case 'call': {
        return FabrivalRuntimeError.notCallable(typeName);
      }

      default: {
        return FabrivalRuntimeError.unsupportedMethod(
          AccessExec.#nameText(/** @type {string} */ (name)), typeName);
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
   * @type {Readonly<Record<string, string>>} For each form, its name in an
   * error message's context.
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
