import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricBytes} FabricBytes */
/** @typedef {import('@this/data-model').FabricInteger} FabricInteger */
/** @typedef {import('#x/Environment').Environment} Environment */
/** @typedef {import('#x/Expression').Expression} Expression */

/**
 * One part of a construction: a parenthesized expression at a value
 * position of a compound literal, per the manual's Flan page.
 * It holds the expression, the position it is at, and its source text, for
 * errors. Evaluating it evaluates the expression and checks that the result
 * is of a type the position takes: any value for an element, a record value,
 * an instance payload, or a primitive form payload (whose fit to its type the
 * construction checks); a `string` for a record key; a `symbol` for an
 * instance or hash tag; a non-empty `bytes` for a hash payload; and a
 * positive `integer` for a hole count.
 */
export class Part {
  /** @type {string} The position, one of {@link Part.POSITIONS}. */
  #position;

  /** @type {string} The source text, parentheses included. */
  #text;

  /** @type {Expression} The expression. */
  #expression;

  /**
   * Constructs an instance.
   *
   * @param {string} position The position, one of {@link Part.POSITIONS}.
   * @param {string} text The source text, parentheses included.
   * @param {Expression} expression The expression.
   */
  constructor(position, text, expression) {
    if (!Part.POSITIONS.includes(position)) {
      throw FabrivalArgumentError.mustBeOneOf('position', Part.POSITIONS);
    } else if (typeof text !== 'string') {
      throw FabrivalArgumentError.mustBe('text', 'string');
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

  /** @returns {string} The source text, parentheses included. */
  get text() {
    return this.#text;
  }

  /**
   * Evaluates the expression in the given environment and checks the
   * result's type against the position. A runtime error, from the
   * expression or the check, is wrapped to say which part failed.
   *
   * @param {Environment} env The environment.
   * @param {?{ defaultHashAlgorithm?: ?string }} [options] Evaluation
   *   options, as {@link Expression#evaluate} takes them.
   * @returns {BaseFabricValue} The result.
   * @throws {FabrivalRuntimeError} Thrown if the expression fails or its
   *   result is not of a type the position takes.
   */
  evaluate(env, options = null) {
    const position = this.#position;

    try {
      const value = this.#expression.evaluate(env, options);

      Part.#check(position, value);

      return value;
    } catch (e) {
      if (e instanceof FabrivalRuntimeError) {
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
   * @type {ReadonlyArray<string>} The positions, as `@this/parser`'s
   * `BaseValueParser` names them.
   */
  static POSITIONS = Object.freeze([
    'element', 'holeCount', 'recordKey', 'recordValue', 'instanceTag',
    'instancePayload', 'hashTag', 'hashPayload', 'primitivePayload'
  ]);

  /** @type {Map<string, string>} Each position's name, in words. */
  static #NAMES = new Map([
    ['element',         'array element'],
    ['holeCount',       'hole count'],
    ['recordKey',       'record key'],
    ['recordValue',     'record value'],
    ['instanceTag',     'instance tag'],
    ['instancePayload', 'instance payload'],
    ['hashTag',         'hash tag'],
    ['hashPayload',     'hash payload'],
    ['primitivePayload', 'primitive form payload']
  ]);

  /**
   * @type {Map<string, string>} The type each position which takes only one
   * requires; a position not here takes any value.
   */
  static #TYPES = new Map([
    ['holeCount',   'integer'],
    ['recordKey',   'string'],
    ['instanceTag', 'symbol'],
    ['hashTag',     'symbol'],
    ['hashPayload', 'bytes']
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

    switch (position) {
      case 'holeCount': {
        if (/** @type {FabricInteger} */ (value).value < 1n) {
          throw FabrivalRuntimeError.holeCountNotPositive();
        }
        break;
      }

      case 'hashPayload': {
        if (/** @type {FabricBytes} */ (value).length === 0) {
          throw FabrivalRuntimeError.hashPayloadEmpty();
        }
        break;
      }
    }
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
