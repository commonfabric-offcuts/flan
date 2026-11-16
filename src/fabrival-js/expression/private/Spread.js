import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#x/Environment').Environment} Environment */
/** @typedef {import('#x/Expression').Expression} Expression */

/**
 * One spread entry of a construction, per the manual's Flan page: `...` and an
 * expression, as an element of an array literal or an entry of a record
 * literal, standing for the elements (holes included) of the array or the
 * properties of the record the expression yields. It holds the expression, the
 * type of the literal it is in, and its source text, for errors. Evaluating it
 * evaluates the expression and checks that the result is of that type; the
 * `Construction` it is in places what the result holds.
 */
export class Spread {
  /** @type {string} The type of the literal, one of {@link Spread.TYPES}. */
  #type;

  /** @type {string} The source text, from the `...` on. */
  #text;

  /** @type {Expression} The expression. */
  #expression;

  /**
   * Constructs an instance.
   *
   * @param {string} type The type of the literal the spread is in, one of
   *   {@link Spread.TYPES}, which its expression's result must be too.
   * @param {string} text The source text, from the `...` on.
   * @param {Expression} expression The expression.
   */
  constructor(type, text, expression) {
    if (!Spread.TYPES.includes(type)) {
      throw FabrivalArgumentError.mustBeOneOf('type', Spread.TYPES);
    } else if (typeof text !== 'string') {
      throw FabrivalArgumentError.mustBe('text', 'string');
    } else if (typeof expression?.evaluate !== 'function') {
      // Not `instanceof`, which would make an import cycle.
      throw FabrivalArgumentError.mustBe('expression', 'Expression');
    }

    this.#type       = type;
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

  /** @returns {string} The source text, from the `...` on. */
  get text() {
    return this.#text;
  }

  /**
   * @returns {string} The type of the literal the spread is in, one of
   * {@link Spread.TYPES}.
   */
  get type() {
    return this.#type;
  }

  /**
   * Evaluates the expression in the given environment and checks that the
   * result is of this spread's type. Wraps a runtime error, from the
   * expression or the check, in one that names the spread.
   *
   * @param {Environment} env The environment.
   * @param {?{ defaultHashAlgorithm?: ?string }} [options] Evaluation
   *   options, as {@link Expression#evaluate} takes them.
   * @returns {BaseFabricValue} The result, an `array` or a `record` as this
   *   spread's type is.
   * @throws {FabrivalRuntimeError} Thrown if the expression fails or its
   *   result is not of this spread's type.
   */
  evaluate(env, options = null) {
    const type = this.#type;
    const name = `${type} spread`;

    try {
      const value = this.#expression.evaluate(env, options);

      if (value.typeName !== type) {
        throw FabrivalRuntimeError.partWrongType(name, type, value.typeName);
      }

      return value;
    } catch (e) {
      if (e instanceof FabrivalRuntimeError) {
        throw FabrivalRuntimeError.inPart(name, this.#text, e);
      }
      throw e;
    }
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} The types of literal a spread may be in,
   * which are the types its expression's result may be.
   */
  static TYPES = Object.freeze(['array', 'record']);

  static {
    Object.freeze(this);
  }
}
