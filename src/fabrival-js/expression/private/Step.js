import { BaseFabricValue } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { Construction } from '#p/Construction';
import { Part } from '#p/Part';
import { Spread } from '#p/Spread';

/** @typedef {import('@this/data-model').FabricArray} FabricArray */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * One step of an accessor expression: the bracket form, holding the key or
 * index; the getter form, holding the accessor name; the method form,
 * holding the method name and its arguments; or the call form, holding its
 * arguments. The bracket form is a call of the method `[]` with the key as
 * its one argument, and holds it as that argument; the call form is a call of
 * the method `()` with its arguments, and holds that name.
 * Each argument is a value (a literal with no steps), a {@link Construction}
 * (a compound literal with expressions inside it, with no steps), or a
 * {@link Part} at the position `methodArgument`, `callArgument`, or
 * `bracketKey` (any other expression); and among a method's or a call's
 * arguments, an argument may also be a {@link Spread} at the position
 * `argument`, which stands for the elements of its array. A construction, a
 * part, or a spread is evaluated each time the step is applied. Every step
 * also carries its source text, for error messages. Make one with
 * {@link Step.bracket}, {@link Step.call}, {@link Step.getter}, or
 * {@link Step.method}.
 */
export class Step {
  /** @type {string} The kind, one of {@link Step.KINDS}. */
  #kind;

  /** @type {string} The step's source text, whitespace trimmed. */
  #text;

  /**
   * @type {?string} For the getter and method forms, the name; for the call
   * form, {@link Step.CALL_NAME}.
   */
  #name;

  /**
   * @type {?(BaseFabricValue|Construction|Part)} For the bracket form, the
   * key or index, its one argument.
   */
  #key;

  /**
   * @type {?ReadonlyArray<BaseFabricValue|Construction|Part|Spread>} For the
   * method and call forms, the arguments; for the bracket form, the key, as
   * the one argument.
   */
  #args;

  /** @type {boolean} Whether every argument is a value (or there are none). */
  #argsAreValues;

  /** @type {boolean} Whether any argument is a spread. */
  #hasSpread;

  /**
   * Constructs an instance. Use the static factories rather than calling
   * this directly.
   *
   * @param {string} kind The kind, one of {@link Step.KINDS}.
   * @param {string} text The step's source text.
   * @param {?string} name For the getter and method forms, the name; for
   *   the call form, {@link Step.CALL_NAME}.
   * @param {?Array<BaseFabricValue|Construction|Part|Spread>} args For the
   *   method and call forms, the arguments; for the bracket form, the key, as
   *   the one argument.
   */
  constructor(kind, text, name, args) {
    const isBracket = (kind === 'bracket');
    const hasArgs   = isBracket || (kind === 'method') || (kind === 'call');
    const argList   = Array.isArray(args) ? args : [];

    if (!Step.KINDS.includes(kind)) {
      throw FabrivalArgumentError.mustBeOneOf('kind', Step.KINDS);
    } else if (typeof text !== 'string') {
      throw FabrivalArgumentError.mustBe('text', 'string');
    } else if (isBracket === (typeof name === 'string')) {
      throw FabrivalArgumentError.mustBe('name', 'string for `call`, `getter`, or `method`');
    } else if ((kind === 'call') && (name !== Step.CALL_NAME)) {
      throw FabrivalArgumentError.mustBe('name', '`()` for `call`');
    } else if (hasArgs !== Array.isArray(args)) {
      throw FabrivalArgumentError.mustBe('args', 'Array for `bracket`, `call`, or `method`');
    } else if (isBracket && (argList.length !== 1)) {
      throw FabrivalArgumentError.mustBe('args', 'one key for `bracket`');
    } else if (!argList.every(Step.#isArgument)) {
      throw FabrivalArgumentError.mustBe('args', 'Array<BaseFabricValue|Construction|Part|Spread>');
    } else if (isBracket && (argList[0] instanceof Spread)) {
      throw FabrivalArgumentError.mustBe('args', 'one key, not a spread, for `bracket`');
    }

    this.#kind = kind;
    this.#text = text;
    this.#name = name;
    // A bracket step's key is checked above not to be a spread.
    this.#key  = isBracket
      ? /** @type {BaseFabricValue|Construction|Part} */ (argList[0])
      : null;
    this.#args = hasArgs ? Object.freeze([...argList]) : null;
    this.#argsAreValues = argList.every((a) => a instanceof BaseFabricValue);
    this.#hasSpread     = argList.some((a) => a instanceof Spread);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {ReadonlyArray<BaseFabricValue|Construction|Part|Spread>} For
   * the method and call forms, the arguments; for the bracket form, the key,
   * as the one argument.
   * @throws {FabrivalArgumentError} Thrown if this is a getter-form step.
   */
  get args() {
    if (this.#args === null) {
      throw FabrivalArgumentError.mustBe('step', 'bracket-, call-, or method-form step');
    }

    return this.#args;
  }

  /**
   * @returns {boolean} Whether every argument is a value, and none a
   * construction or a part which needs evaluating (`true` for a getter-form
   * step).
   */
  get argsAreValues() {
    return this.#argsAreValues;
  }

  /** @returns {boolean} Whether any argument is a spread. */
  get hasSpread() {
    return this.#hasSpread;
  }

  /**
   * @returns {ReadonlyArray<string>} The names of the variables this step's
   * arguments refer to, each once, in order of first appearance; frozen.
   */
  get freeVariables() {
    if (this.#argsAreValues) {
      return Step.#NO_VARIABLES;
    }

    const names = new Set();

    for (const arg of /** @type {ReadonlyArray<*>} */ (this.#args)) {
      if (!(arg instanceof BaseFabricValue)) {
        for (const name of arg.freeVariables) {
          names.add(name);
        }
      }
    }

    return Object.freeze([...names]);
  }

  /**
   * @returns {BaseFabricValue|Construction|Part} For the bracket form, the
   * key or index.
   * @throws {FabrivalArgumentError} Thrown if this is not a bracket-form step.
   */
  get key() {
    if (this.#key === null) {
      throw FabrivalArgumentError.mustBe('step', 'bracket-form step');
    }

    return this.#key;
  }

  /** @returns {string} The kind, one of {@link Step.KINDS}. */
  get kind() {
    return this.#kind;
  }

  /**
   * @returns {string} For the getter and method forms, the name; for the
   * call form, {@link Step.CALL_NAME}.
   * @throws {FabrivalArgumentError} Thrown if this is a bracket-form step.
   */
  get name() {
    if (this.#name === null) {
      throw FabrivalArgumentError.mustBe('step', 'call-, getter-, or method-form step');
    }

    return this.#name;
  }

  /** @returns {string} The step's source text, whitespace trimmed. */
  get text() {
    return this.#text;
  }

  /**
   * Gets the values of the arguments of a method- or call-form step, for
   * applying the step: each argument as it is, if it is a value, or else
   * evaluated, left to right. A spread's value is its array, in the spread's
   * place; see {@link #spreadCount} and {@link #spreadValues}.
   *
   * @param {Environment} env The environment the whole expression is
   *   evaluated in.
   * @returns {ReadonlyArray<BaseFabricValue>} The values.
   */
  argValues(env) {
    const args = /** @type {ReadonlyArray<*>} */ (this.#args);

    return this.#argsAreValues
      ? args
      : args.map((arg) => Step.#valueOf(arg, env));
  }

  /**
   * Gets the count of the arguments that the values of this step's
   * arguments, as {@link #argValues} gives them, stand for: one for each
   * argument, except that a spread stands for its array's elements.
   *
   * @param {ReadonlyArray<BaseFabricValue>} values The values.
   * @returns {number} The count.
   */
  spreadCount(values) {
    const args  = /** @type {ReadonlyArray<*>} */ (this.#args);
    let   count = 0;

    for (let i = 0; i < args.length; i++) {
      count += (args[i] instanceof Spread)
        ? /** @type {FabricArray} */ (values[i]).length
        : 1;
    }

    return count;
  }

  /**
   * Gets the arguments that the values of this step's arguments, as
   * {@link #argValues} gives them, stand for: each value in order, with each
   * spread's array's elements in its place.
   *
   * @param {ReadonlyArray<BaseFabricValue>} values The values.
   * @returns {Array<BaseFabricValue>} The arguments.
   */
  spreadValues(values) {
    const args   = /** @type {ReadonlyArray<*>} */ (this.#args);
    const result = [];

    for (let i = 0; i < args.length; i++) {
      if (!(args[i] instanceof Spread)) {
        result.push(values[i]);
        continue;
      }

      // A spread among arguments has no holes (see `Spread`).
      const items = /** @type {FabricArray} */ (values[i]).items();

      while (items.next()) {
        result.push(/** @type {BaseFabricValue} */ (items.element));
      }
    }

    return result;
  }

  /**
   * Gets the value of the key of a bracket-form step, its one argument, for
   * applying the step, as {@link #argValues} gets an argument's value.
   *
   * @param {Environment} env The environment the whole expression is
   *   evaluated in.
   * @returns {BaseFabricValue} The value.
   */
  keyValue(env) {
    const key = /** @type {BaseFabricValue|Construction|Part} */ (this.#key);

    return this.#argsAreValues
      ? /** @type {BaseFabricValue} */ (key)
      : Step.#valueOf(key, env);
  }

  //
  // Static members
  //

  /** @type {string} The name of the method which a call-form step calls. */
  static CALL_NAME = '()';

  /** @type {ReadonlyArray<string>} The kinds. */
  static KINDS = Object.freeze(['bracket', 'call', 'getter', 'method']);

  /** @type {ReadonlyArray<string>} Empty, for {@link #freeVariables}. */
  static #NO_VARIABLES = Object.freeze([]);

  /**
   * Makes a bracket-form step.
   *
   * @param {string} text The step's source text.
   * @param {BaseFabricValue|Construction|Part} key The key or index.
   * @returns {Step} The step.
   */
  static bracket(text, key) {
    return new Step('bracket', text, null, [key]);
  }

  /**
   * Makes a call-form step.
   *
   * @param {string} text The step's source text.
   * @param {Array<BaseFabricValue|Construction|Part|Spread>} args The
   *   arguments.
   * @returns {Step} The step.
   */
  static call(text, args) {
    return new Step('call', text, Step.CALL_NAME, args);
  }

  /**
   * Makes a getter-form step.
   *
   * @param {string} text The step's source text.
   * @param {string} name The accessor name.
   * @returns {Step} The step.
   */
  static getter(text, name) {
    return new Step('getter', text, name, null);
  }

  /**
   * Makes a method-form step.
   *
   * @param {string} text The step's source text.
   * @param {string} name The method name.
   * @param {Array<BaseFabricValue|Construction|Part|Spread>} args The
   *   arguments.
   * @returns {Step} The step.
   */
  static method(text, name, args) {
    return new Step('method', text, name, args);
  }

  /**
   * Tells whether something is an argument of a step: a value, a
   * construction, a part, or a spread.
   *
   * @param {*} arg The thing.
   * @returns {boolean} Whether it is.
   */
  static #isArgument(arg) {
    return (arg instanceof BaseFabricValue) || (arg instanceof Construction)
      || (arg instanceof Part) || (arg instanceof Spread);
  }

  /**
   * Gets the value of one argument: a value as it is, or a construction, a
   * part, or a spread evaluated.
   *
   * @param {BaseFabricValue|Construction|Part|Spread} arg The argument.
   * @param {Environment} env The environment.
   * @returns {BaseFabricValue} The value.
   */
  static #valueOf(arg, env) {
    return (arg instanceof BaseFabricValue) ? arg : arg.evaluate(env);
  }

  static {
    Object.freeze(this);
  }
}
