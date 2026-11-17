import { BaseFabricValue } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { Construction } from '#p/Construction';
import { Part } from '#p/Part';
import { Spread } from '#p/Spread';

/** @typedef {import('@this/data-model').FabricArray} FabricArray */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * One of the forms which follow an expression and apply to its value, the
 * receiver: an accessor, holding its name; a method call, holding the method
 * name and its arguments; the bracket form, holding the key or index; or a
 * call, holding its arguments. The bracket form is a call of the method `[]`
 * with the key as its one argument, and holds it as that argument; a call is
 * a call of the method `()` with its arguments, and holds that name.
 * Each argument is a value (a literal with nothing applied to it), a
 * {@link Construction} (a compound literal with expressions inside it, with
 * nothing applied to it), or a {@link Part} at the position `methodArgument`,
 * `callArgument`, or `bracketKey` (any other expression); and among a
 * method call's or a call's arguments, an argument may also be a
 * {@link Spread} at the position `argument`, which stands for the elements
 * of its array. A construction, a part, or a spread is evaluated each time
 * the instance is applied. Every instance also carries its source text, for
 * error messages. Make one with {@link Access.accessor},
 * {@link Access.bracket}, {@link Access.call}, or {@link Access.method}.
 */
export class Access {
  /** @type {string} The kind, one of {@link Access.KINDS}. */
  #kind;

  /** @type {string} The source text, whitespace trimmed. */
  #text;

  /**
   * @type {?string} For an accessor and a method call, the name; for a
   * call, {@link Access.CALL_NAME}.
   */
  #name;

  /**
   * @type {?(BaseFabricValue|Construction|Part)} For the bracket form, the
   * key or index, its one argument.
   */
  #key;

  /**
   * @type {?ReadonlyArray<BaseFabricValue|Construction|Part|Spread>} For a
   * method call and a call, the arguments; for the bracket form, the key, as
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
   * @param {string} kind The kind, one of {@link Access.KINDS}.
   * @param {string} text The source text.
   * @param {?string} name For an accessor and a method call, the name; for
   *   a call, {@link Access.CALL_NAME}.
   * @param {?Array<BaseFabricValue|Construction|Part|Spread>} args For a
   *   method call and a call, the arguments; for the bracket form, the key,
   *   as the one argument.
   */
  constructor(kind, text, name, args) {
    const isBracket = (kind === 'bracket');
    const hasArgs   = isBracket || (kind === 'method') || (kind === 'call');
    const argList   = Array.isArray(args) ? args : [];

    if (!Access.KINDS.includes(kind)) {
      throw FabrivalArgumentError.mustBeOneOf('kind', Access.KINDS);
    } else if (typeof text !== 'string') {
      throw FabrivalArgumentError.mustBe('text', 'string');
    } else if (isBracket === (typeof name === 'string')) {
      throw FabrivalArgumentError.mustBe('name', 'string for `accessor`, `call`, or `method`');
    } else if ((kind === 'call') && (name !== Access.CALL_NAME)) {
      throw FabrivalArgumentError.mustBe('name', '`()` for `call`');
    } else if (hasArgs !== Array.isArray(args)) {
      throw FabrivalArgumentError.mustBe('args', 'Array for `bracket`, `call`, or `method`');
    } else if (isBracket && (argList.length !== 1)) {
      throw FabrivalArgumentError.mustBe('args', 'one key for `bracket`');
    } else if (!argList.every(Access.#isArgument)) {
      throw FabrivalArgumentError.mustBe('args', 'Array<BaseFabricValue|Construction|Part|Spread>');
    } else if (isBracket && (argList[0] instanceof Spread)) {
      throw FabrivalArgumentError.mustBe('args', 'one key, not a spread, for `bracket`');
    }

    this.#kind = kind;
    this.#text = text;
    this.#name = name;
    // The bracket form's key is checked above not to be a spread.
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
   * a method call and a call, the arguments; for the bracket form, the key,
   * as the one argument.
   * @throws {FabrivalArgumentError} Thrown if this is an accessor.
   */
  get args() {
    if (this.#args === null) {
      throw FabrivalArgumentError.mustBe('access', 'bracket form, call, or method call');
    }

    return this.#args;
  }

  /**
   * @returns {boolean} Whether every argument is a value, and none a
   * construction or a part which needs evaluating (`true` for an accessor).
   */
  get argsAreValues() {
    return this.#argsAreValues;
  }

  /** @returns {boolean} Whether any argument is a spread. */
  get hasSpread() {
    return this.#hasSpread;
  }

  /**
   * @returns {ReadonlyArray<string>} The names of the variables the
   * arguments refer to, each once, in order of first appearance; frozen.
   */
  get freeVariables() {
    if (this.#argsAreValues) {
      return Access.#NO_VARIABLES;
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
   * @throws {FabrivalArgumentError} Thrown if this is not the bracket form.
   */
  get key() {
    if (this.#key === null) {
      throw FabrivalArgumentError.mustBe('access', 'bracket form');
    }

    return this.#key;
  }

  /** @returns {string} The kind, one of {@link Access.KINDS}. */
  get kind() {
    return this.#kind;
  }

  /**
   * @returns {string} What this is, in the words an error message's context
   * uses: `accessor`, `bracket form`, `call`, or `method call`.
   */
  get kindName() {
    return Access.#KIND_NAMES[this.#kind];
  }

  /**
   * @returns {string} For an accessor and a method call, the name; for a
   * call, {@link Access.CALL_NAME}.
   * @throws {FabrivalArgumentError} Thrown if this is the bracket form.
   */
  get name() {
    if (this.#name === null) {
      throw FabrivalArgumentError.mustBe('access', 'accessor, call, or method call');
    }

    return this.#name;
  }

  /** @returns {string} The source text, whitespace trimmed. */
  get text() {
    return this.#text;
  }

  /**
   * Gets the values of the arguments of a method call or a call, for
   * applying it: each argument as it is, if it is a value, or else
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
      : args.map((arg) => Access.#valueOf(arg, env));
  }

  /**
   * Gets the count of the arguments that the values of this instance's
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
   * Gets the arguments that the values of this instance's arguments, as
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
   * Gets the value of the key of the bracket form, its one argument, for
   * applying it, as {@link #argValues} gets an argument's value.
   *
   * @param {Environment} env The environment the whole expression is
   *   evaluated in.
   * @returns {BaseFabricValue} The value.
   */
  keyValue(env) {
    const key = /** @type {BaseFabricValue|Construction|Part} */ (this.#key);

    return this.#argsAreValues
      ? /** @type {BaseFabricValue} */ (key)
      : Access.#valueOf(key, env);
  }

  //
  // Static members
  //

  /** @type {string} The name of the method which a call calls. */
  static CALL_NAME = '()';

  /** @type {ReadonlyArray<string>} The kinds. */
  static KINDS = Object.freeze(['accessor', 'bracket', 'call', 'method']);

  /**
   * @type {Readonly<Record<string, string>>} For each kind, its name in an
   * error message's context.
   */
  static #KIND_NAMES = Object.freeze({
    accessor: 'accessor',
    bracket:  'bracket form',
    call:     'call',
    method:   'method call'
  });

  /** @type {ReadonlyArray<string>} Empty, for {@link #freeVariables}. */
  static #NO_VARIABLES = Object.freeze([]);

  /**
   * Makes an accessor.
   *
   * @param {string} text The source text.
   * @param {string} name The accessor name.
   * @returns {Access} The instance.
   */
  static accessor(text, name) {
    return new Access('accessor', text, name, null);
  }

  /**
   * Makes a bracket form.
   *
   * @param {string} text The source text.
   * @param {BaseFabricValue|Construction|Part} key The key or index.
   * @returns {Access} The instance.
   */
  static bracket(text, key) {
    return new Access('bracket', text, null, [key]);
  }

  /**
   * Makes a call.
   *
   * @param {string} text The source text.
   * @param {Array<BaseFabricValue|Construction|Part|Spread>} args The
   *   arguments.
   * @returns {Access} The instance.
   */
  static call(text, args) {
    return new Access('call', text, Access.CALL_NAME, args);
  }

  /**
   * Makes a method call.
   *
   * @param {string} text The source text.
   * @param {string} name The method name.
   * @param {Array<BaseFabricValue|Construction|Part|Spread>} args The
   *   arguments.
   * @returns {Access} The instance.
   */
  static method(text, name, args) {
    return new Access('method', text, name, args);
  }

  /**
   * Tells whether something is an argument: a value, a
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
