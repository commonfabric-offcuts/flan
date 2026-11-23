import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricInt} FabricInt */
/** @typedef {import('#x/Environment').Environment} Environment */
/** @typedef {import('#x/Expression').Expression} Expression */

/**
 * An expression at a position, per the manual's Flan page: one part of a
 * construction, at a position of a compound literal, written as it stands at a
 * value position (an array element, a record value, or a hole count) and in
 * parentheses at a key position (a record key or an instance tag) or as an
 * instance's payload in parentheses; or an argument, written as it stands
 * among a method call's or a call's arguments or as a bracket form's key,
 * where it is anything other than a literal by itself. It holds the
 * expression, the position it is at, and its source text, for errors.
 * Evaluating it evaluates the expression and checks that the result is of a
 * type the position takes: any value for an element, a record value, an
 * instance payload, a method or call argument, or a bracket key (whose method
 * checks it); a `string` for a record key; a `symbol` for an instance tag;
 * and a positive `int` for a hole count.
 */
export class Part {
  /** @type {string} The position, one of {@link Part.POSITIONS}. */
  #position;

  /**
   * @type {?string} The source text, any parentheses included, or `null` if
   * it was not kept.
   */
  #text;

  /** @type {Expression} The expression. */
  #expression;

  /**
   * Constructs an instance.
   *
   * @param {string} position The position, one of {@link Part.POSITIONS}.
   * @param {?string} text The source text, any parentheses included; or
   *   `null` if it was not kept, in which case an error from the expression
   *   is not wrapped in one which names the part.
   * @param {Expression} expression The expression.
   */
  constructor(position, text, expression) {
    if (!Part.POSITIONS.includes(position)) {
      throw FabrivalArgumentError.mustBeOneOf('position', Part.POSITIONS);
    } else if ((text !== null) && (typeof text !== 'string')) {
      throw FabrivalArgumentError.mustBe('text', 'string or null');
    } else if (typeof expression?.evaluate !== 'function') {
      // Not `instanceof`, which would make an import cycle.
      throw FabrivalArgumentError.mustBe('expression', 'Expression');
    }

    this.#position   = position;
    this.#text       = text;
    this.#expression = expression;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {Expression} The expression. */
  get expression() {
    return this.#expression;
  }

  /**
   * @returns {ReadonlyArray<string>} The names of the variables the
   * expression refers to, as {@link Expression#freeVariables} gives them.
   */
  get freeVariables() {
    return this.#expression.freeVariables;
  }

  /** @returns {string} The position, one of {@link Part.POSITIONS}. */
  get position() {
    return this.#position;
  }

  /**
   * @returns {?string} The source text, any parentheses included, or `null`
   * if it was not kept.
   */
  get text() {
    return this.#text;
  }

  /**
   * Evaluates the expression in the given environment and checks the result's
   * type against the position. Wraps a runtime error, from the expression or
   * the check, in one that names the part that failed, if the part's text
   * was kept.
   *
   * @param {Environment} env The environment.
   * @returns {BaseFabricValue} The result.
   * @throws {FabrivalRuntimeError} Thrown if the expression fails or its
   *   result is not of a type the position takes.
   */
  evaluate(env) {
    const position = this.#position;

    try {
      // An expression may produce no value; anything else here always
      // produces one.
      const expression = /** @type {*} */ (this.#expression);
      const value      = (typeof expression.evaluateElseNull === 'function')
        ? expression.evaluateElseNull(env)
        : expression.evaluate(env);

      if (value === null) {
        throw FabrivalRuntimeError.noValueFor(
          Part.#withArticle(Part.#nameOf(position)));
      }

      Part.#check(position, value);

      return value;
    } catch (e) {
      if ((e instanceof FabrivalRuntimeError) && (this.#text !== null)) {
        throw FabrivalRuntimeError.inPart(
          Part.#nameOf(position), this.#text, e);
      }
      throw e;
    }
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} The positions: those of a compound literal,
   * as `@this/fval-syntax`'s `BaseValueParser` names them, and those of an
   * argument or a key.
   */
  static POSITIONS = Object.freeze([
    'element', 'holeCount', 'recordKey', 'recordValue', 'instanceTag',
    'instancePayload', 'methodArgument', 'bracketKey', 'callArgument'
  ]);

  /** @type {Map<string, string>} Each position's name, in words. */
  static #NAMES = new Map([
    ['element',         'array element'],
    ['holeCount',       'hole count'],
    ['recordKey',       'record key'],
    ['recordValue',     'record value'],
    ['instanceTag',     'instance tag'],
    ['instancePayload', 'instance payload'],
    ['methodArgument',  'method argument'],
    ['bracketKey',      'bracket key'],
    ['callArgument',    'call argument']
  ]);

  /**
   * @type {Map<string, string>} The type each position which takes only one
   * requires; a position not here takes any value.
   */
  static #TYPES = new Map([
    ['holeCount',   'int'],
    ['recordKey',   'string'],
    ['instanceTag', 'symbol']
  ]);

  /**
   * Checks a part's value against what its position takes.
   *
   * @param {string} position The position.
   * @param {BaseFabricValue} value The value.
   * @throws {FabrivalRuntimeError} Thrown if the position does not take it.
   */
  static #check(position, value) {
    const type = Part.#TYPES.get(position);

    if (type === undefined) {
      return;
    } else if (value.typeName !== type) {
      throw FabrivalRuntimeError.partWrongType(
        Part.#nameOf(position), type, value.typeName);
    }

    if ((position === 'holeCount')
        && (/** @type {FabricInt} */ (value).value < 1n)) {
      throw FabrivalRuntimeError.holeCountNotPositive();
    }
  }

  /**
   * Puts the indefinite article before a position's name.
   *
   * @param {string} name The name, in words.
   * @returns {string} The name with `a` or `an` before it.
   */
  static #withArticle(name) {
    return /^[aeiou]/.test(name) ? `an ${name}` : `a ${name}`;
  }

  /**
   * Gets a position's name, in words.
   *
   * @param {string} position The position, one of {@link Part.POSITIONS}.
   * @returns {string} The name.
   */
  static #nameOf(position) {
    return /** @type {string} */ (Part.#NAMES.get(position));
  }

  static {
    Object.freeze(this);
  }
}
