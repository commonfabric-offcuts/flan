import { FabricInstance } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */
/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/** @typedef {import('#x/Construction').Construction} Construction */
/** @typedef {import('#x/Literal').Literal} Literal */
/** @typedef {import('#x/Part').Part} Part */
/** @typedef {import('#x/Spread').Spread} Spread */

/**
 * One of the forms which follow an expression and apply to its value, the
 * receiver: a getter call, holding its name; a method call, holding the method
 * name and its arguments; the bracket form, holding the key or index; or a
 * call, holding its arguments. Each is a call of a method, which
 * {@link #methodName} names: a method call, of the method it names; an
 * getter call `.<name>`, of the method `get <name>` with no arguments; the
 * bracket form, of the method `op []` with the key as its one argument,
 * which it holds as that argument; and a call, of the method `op ()` with
 * its arguments. Which of the four an instance is, is its **form**, one of
 * {@link Access.FORMS}. Each argument is a {@link Literal} (a literal value
 * with nothing applied to it), a {@link Construction} (a compound literal
 * with expressions inside it, with nothing applied to it), or a {@link Part}
 * at the position `methodArgument`, `callArgument`, or `bracketKey` (any
 * other expression); and among a method call's or a call's arguments, an
 * argument may also be a {@link Spread} at the position `argument`, which
 * stands for the elements of its array. A construction, a part, or a spread
 * is evaluated each time the instance is applied. Every instance also
 * carries its source text, for error messages. Make one with
 * {@link Access.getter}, {@link Access.bracket}, {@link Access.call}, or
 * {@link Access.method}.
 *
 * As a value, it is the instance
 * `core.flan.ast.Access@1 { form, name, args }` (see the manual's page on
 * Flan AST types).
 */
export class Access extends FabricInstance {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {string} The form, one of {@link Access.FORMS}. */
  #form;

  /** @type {string} The source text, whitespace trimmed. */
  #text;

  /** @type {?string} For a getter call and a method call, the name. */
  #name;

  /** @type {string} The name of the method this calls. */
  #methodName;

  /**
   * @type {?(Literal|Construction|Part)} For the bracket form, the key or
   * index, its one argument.
   */
  #key;

  /**
   * @type {?ReadonlyArray<Literal|Construction|Part|Spread>} For a method
   * call and a call, the arguments; for the bracket form, the key, as the one
   * argument.
   */
  #args;

  /**
   * @type {boolean} Whether every argument is a literal (or there are none).
   */
  #argsAreLiterals;

  /** @type {boolean} Whether any argument is a spread. */
  #hasSpread;

  /**
   * Constructs an instance. Use the static factories rather than calling
   * this directly.
   *
   * @param {string} form The form, one of {@link Access.FORMS}.
   * @param {string} text The source text.
   * @param {?string} name For a getter call and a method call, the name.
   * @param {?Array<Literal|Construction|Part|Spread>} args For a method call
   *   and a call, the arguments; for the bracket form, the key, as the one
   *   argument.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(form, text, name, args, span = null) {
    const isBracket = (form === 'bracket');
    const isNamed   = (form === 'getter') || (form === 'method');
    const hasArgs   = (form !== 'getter');
    const argList   = Array.isArray(args) ? args : [];

    if (!Access.FORMS.includes(form)) {
      throw FabrivalArgumentError.mustBeOneOf('form', Access.FORMS);
    } else if (typeof text !== 'string') {
      throw FabrivalArgumentError.mustBe('text', 'string');
    } else if (isNamed !== (typeof name === 'string')) {
      throw FabrivalArgumentError.mustBe('name', 'string for `getter` or `method`');
    } else if (hasArgs !== Array.isArray(args)) {
      throw FabrivalArgumentError.mustBe('args', 'Array for `bracket`, `call`, or `method`');
    } else if (isBracket && (argList.length !== 1)) {
      throw FabrivalArgumentError.mustBe('args', 'one key for `bracket`');
    } else if (!argList.every(Access.#isArgument)) {
      throw FabrivalArgumentError.mustBe('args', 'Array<Literal|Construction|Part|Spread>');
    } else if (isBracket && (argList[0].kind === 'spread')) {
      throw FabrivalArgumentError.mustBe('args', 'one key, not a spread, for `bracket`');
    }

    const theArgs = hasArgs ? Object.freeze([...argList]) : null;
    const theSpan = AstPayload.spanOf(span);
    /** @type {Array<[string, BaseFabricValue]>} */
    const fields  = [['form', AstPayload.symbol(form)]];

    if (isNamed) {
      fields.push(['name', AstPayload.string(/** @type {string} */ (name))]);
    }

    if (theArgs !== null) {
      fields.push(['args', AstPayload.array(theArgs)]);
    }

    super(Access.TAG, AstPayload.payload(fields, theSpan));

    this.#form       = form;
    this.#text       = text;
    this.#name       = name;
    this.#methodName = Access.#methodNameOf(form, name);
    // The bracket form's key is checked above not to be a spread.
    this.#key  = isBracket
      ? /** @type {Literal|Construction|Part} */ (argList[0])
      : null;
    this.#args = theArgs;
    this.#argsAreLiterals = argList.every((a) => a.kind === 'literal');
    this.#hasSpread       = argList.some((a) => a.kind === 'spread');
    this.#span            = theSpan;
  }

  //
  // Instance members
  //

  /**
   * @returns {ReadonlyArray<Literal|Construction|Part|Spread>} For a method
   * call and a call, the arguments; for the bracket form, the key, as the one
   * argument.
   * @throws {FabrivalArgumentError} Thrown if this is a getter call.
   */
  get args() {
    if (this.#args === null) {
      throw FabrivalArgumentError.mustBe('access', 'bracket form, call, or method call');
    }

    return this.#args;
  }

  /**
   * @returns {boolean} Whether every argument is a literal, and none a
   * construction, a part, or a spread, which needs evaluating (`true` for a
   * getter call).
   */
  get argsAreLiterals() {
    return this.#argsAreLiterals;
  }

  /** @returns {string} The form, one of {@link Access.FORMS}. */
  get form() {
    return this.#form;
  }

  /** @returns {boolean} Whether any argument is a spread. */
  get hasSpread() {
    return this.#hasSpread;
  }

  /**
   * @returns {Literal|Construction|Part} For the bracket form, the key or
   * index.
   * @throws {FabrivalArgumentError} Thrown if this is not the bracket form.
   */
  get key() {
    if (this.#key === null) {
      throw FabrivalArgumentError.mustBe('access', 'bracket form');
    }

    return this.#key;
  }

  /** @returns {'access'} The kind of node this is. */
  get kind() {
    return 'access';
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

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  /** @returns {string} The source text, whitespace trimmed. */
  get text() {
    return this.#text;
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

  /** @type {ReadonlyArray<string>} The forms. */
  static FORMS = Object.freeze(['getter', 'bracket', 'call', 'method']);

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Access');

  /** @type {ReadonlyArray<string>} The kinds of node an argument may be. */
  static #ARGUMENT_KINDS =
    Object.freeze(['literal', 'construction', 'part', 'spread']);

  /**
   * Makes a getter call.
   *
   * @param {string} text The source text.
   * @param {string} name The name after the dot.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {Access} The instance.
   */
  static getter(text, name, span = null) {
    return new Access('getter', text, name, null, span);
  }

  /**
   * Makes a bracket form.
   *
   * @param {string} text The source text.
   * @param {Literal|Construction|Part} key The key or index.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {Access} The instance.
   */
  static bracket(text, key, span = null) {
    return new Access('bracket', text, null, [key], span);
  }

  /**
   * Makes a call.
   *
   * @param {string} text The source text.
   * @param {Array<Literal|Construction|Part|Spread>} args The arguments.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {Access} The instance.
   */
  static call(text, args, span = null) {
    return new Access('call', text, null, args, span);
  }

  /**
   * Makes a method call.
   *
   * @param {string} text The source text.
   * @param {string} name The method name.
   * @param {Array<Literal|Construction|Part|Spread>} args The arguments.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {Access} The instance.
   */
  static method(text, name, args, span = null) {
    return new Access('method', text, name, args, span);
  }

  /**
   * Tells whether something is an argument: a literal, a construction, a
   * part, or a spread.
   *
   * @param {*} arg The thing.
   * @returns {boolean} Whether it is.
   */
  static #isArgument(arg) {
    return Access.#ARGUMENT_KINDS.includes(arg?.kind);
  }

  /**
   * Gets the name of the method which an instance of a form calls.
   *
   * @param {string} form The form, one of {@link Access.FORMS}.
   * @param {?string} name For a getter call and a method call, the name.
   * @returns {string} The method name.
   */
  static #methodNameOf(form, name) {
    switch (form) {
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

  static {
    Object.freeze(this);
  }
}
