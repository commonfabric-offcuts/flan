import { BaseFabricValue } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { Construction } from '#p/Construction';
import { Part } from '#p/Part';
import { Spread } from '#p/Spread';

/** @typedef {import('@this/data-model').FabricArray} FabricArray */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * One of the forms which follow an expression and apply to its value, the
 * receiver: a getter call, holding its name; a method call, holding the method
 * name and its arguments; the bracket form, holding the key or index; or a
 * call, holding its arguments. Each is a call of a method, which
 * {@link #methodName} names: a method call, of the method it names; an
 * getter call `.<name>`, of the method `get <name>` with no arguments; the
 * bracket form, of the method `op []` with the key as its one argument,
 * which it holds as that argument; and a call, of the method `op ()` with
 * its arguments.
 * Each argument is a value (a literal with nothing applied to it), a
 * {@link Construction} (a compound literal with expressions inside it, with
 * nothing applied to it), or a {@link Part} at the position `methodArgument`,
 * `callArgument`, or `bracketKey` (any other expression); and among a
 * method call's or a call's arguments, an argument may also be a
 * {@link Spread} at the position `argument`, which stands for the elements
 * of its array. A construction, a part, or a spread is evaluated each time
 * the instance is applied. Every instance also carries its source text, for
 * error messages. Make one with {@link Access.getter},
 * {@link Access.bracket}, {@link Access.call}, or {@link Access.method}.
 */
export class Access {
  /** @type {string} The kind, one of {@link Access.KINDS}. */
  #kind;

  /** @type {string} The source text, whitespace trimmed. */
  #text;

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
   * {@link Access.CALL_METHOD} alone does.
   */
  #isVariadic;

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
   * @param {?string} name For a getter call and a method call, the name.
   * @param {?Array<BaseFabricValue|Construction|Part|Spread>} args For a
   *   method call and a call, the arguments; for the bracket form, the key,
   *   as the one argument.
   */
  constructor(kind, text, name, args) {
    const isBracket = (kind === 'bracket');
    const isNamed   = (kind === 'getter') || (kind === 'method');
    const hasArgs   = (kind !== 'getter');
    const argList   = Array.isArray(args) ? args : [];

    if (!Access.KINDS.includes(kind)) {
      throw FabrivalArgumentError.mustBeOneOf('kind', Access.KINDS);
    } else if (typeof text !== 'string') {
      throw FabrivalArgumentError.mustBe('text', 'string');
    } else if (isNamed !== (typeof name === 'string')) {
      throw FabrivalArgumentError.mustBe('name', 'string for `getter` or `method`');
    } else if (hasArgs !== Array.isArray(args)) {
      throw FabrivalArgumentError.mustBe('args', 'Array for `bracket`, `call`, or `method`');
    } else if (isBracket && (argList.length !== 1)) {
      throw FabrivalArgumentError.mustBe('args', 'one key for `bracket`');
    } else if (!argList.every(Access.#isArgument)) {
      throw FabrivalArgumentError.mustBe('args', 'Array<BaseFabricValue|Construction|Part|Spread>');
    } else if (isBracket && (argList[0] instanceof Spread)) {
      throw FabrivalArgumentError.mustBe('args', 'one key, not a spread, for `bracket`');
    }

    const methodName = Access.#methodNameOf(kind, name);

    this.#kind       = kind;
    this.#text       = text;
    this.#name       = name;
    this.#methodName = methodName;
    this.#member     = `${Access.#MEMBER_PREFIX}${methodName}`;
    this.#isVariadic = (methodName === Access.CALL_METHOD);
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
   * @throws {FabrivalArgumentError} Thrown if this is a getter call.
   */
  get args() {
    if (this.#args === null) {
      throw FabrivalArgumentError.mustBe('access', 'bracket form, call, or method call');
    }

    return this.#args;
  }

  /**
   * @returns {boolean} Whether every argument is a value, and none a
   * construction or a part which needs evaluating (`true` for a getter call).
   */
  get argsAreValues() {
    return this.#argsAreValues;
  }

  /** @returns {boolean} Whether any argument is a spread. */
  get hasSpread() {
    return this.#hasSpread;
  }

  /**
   * @returns {boolean} Whether the method this calls takes any number of
   * arguments, and checks their count itself: so for
   * {@link Access.CALL_METHOD}, whichever form calls it, and for no other.
   */
  get isVariadic() {
    return this.#isVariadic;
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
   * uses: `getter call`, `bracket form`, `call`, or `method call`.
   */
  get kindName() {
    return Access.#KIND_NAMES[this.#kind];
  }

  /**
   * @returns {string} The name of the member which is the method this calls
   * in a value's model protocol: `_model_` and then {@link #methodName}.
   */
  get member() {
    return this.#member;
  }

  /**
   * @returns {string} The name of the method this calls: for a method call,
   * its name; for a getter call, {@link Access.GETTER_PREFIX} and then its
   * name; for the bracket form, {@link Access.BRACKET_METHOD}; for a call,
   * {@link Access.CALL_METHOD}.
   */
  get methodName() {
    return this.#methodName;
  }

  /**
   * @returns {string} For a getter call and a method call, the name as
   * written.
   * @throws {FabrivalArgumentError} Thrown if this is the bracket form or a
   *   call.
   */
  get name() {
    if (this.#name === null) {
      throw FabrivalArgumentError.mustBe('access', 'getter call or method call');
    }

    return this.#name;
  }

  /** @returns {string} The source text, whitespace trimmed. */
  get text() {
    return this.#text;
  }

  /**
   * Gets the values of the arguments of the method this calls, for applying
   * it: none for a getter call, and otherwise each argument as it is, if it is
   * a value, or else evaluated, left to right. A spread's value is its
   * array, in the spread's place; see {@link #spreadCount} and
   * {@link #spreadValues}.
   *
   * @param {Environment} env The environment the whole expression is
   *   evaluated in.
   * @returns {ReadonlyArray<BaseFabricValue>} The values.
   */
  argValues(env) {
    const args = this.#args;

    if (args === null) {
      return Access.#NO_ARGUMENTS;
    }

    return this.#argsAreValues
      ? /** @type {ReadonlyArray<*>} */ (args)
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

  /** @type {string} The name of the method which the bracket form calls. */
  static BRACKET_METHOD = 'op []';

  /** @type {string} The name of the method which a call calls. */
  static CALL_METHOD = 'op ()';

  /**
   * @type {string} What the name of the method which a getter call calls
   * begins with, before the getter call's own name.
   */
  static GETTER_PREFIX = 'get ';

  /** @type {ReadonlyArray<string>} The kinds. */
  static KINDS = Object.freeze(['getter', 'bracket', 'call', 'method']);

  /**
   * @type {Readonly<Record<string, string>>} For each kind, its name in an
   * error message's context.
   */
  static #KIND_NAMES = Object.freeze({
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
   * @type {ReadonlyArray<BaseFabricValue>} Empty, for {@link #argValues}.
   */
  static #NO_ARGUMENTS = Object.freeze([]);

  /** @type {ReadonlyArray<string>} Empty, for {@link #freeVariables}. */
  static #NO_VARIABLES = Object.freeze([]);

  /**
   * Makes a getter call.
   *
   * @param {string} text The source text.
   * @param {string} name The name after the dot.
   * @returns {Access} The instance.
   */
  static getter(text, name) {
    return new Access('getter', text, name, null);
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
    return new Access('call', text, null, args);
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
   * Gets the name of the method which an instance of a kind calls.
   *
   * @param {string} kind The kind, one of {@link Access.KINDS}.
   * @param {?string} name For a getter call and a method call, the name.
   * @returns {string} The method name.
   */
  static #methodNameOf(kind, name) {
    switch (kind) {
      case 'getter': {
        return `${Access.GETTER_PREFIX}${name}`;
      }

      case 'bracket': {
        return Access.BRACKET_METHOD;
      }

      case 'call': {
        return Access.CALL_METHOD;
      }

      default: {
        return /** @type {string} */ (name);
      }
    }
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
