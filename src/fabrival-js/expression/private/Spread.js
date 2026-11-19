import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricArray} FabricArray */
/** @typedef {import('#x/Environment').Environment} Environment */
/** @typedef {import('#x/Expression').Expression} Expression */

/**
 * One spread, per the manual's Flan page: `...` and an expression, as an
 * element of an array literal or an entry of a record literal, standing for
 * the elements (holes included) of the array or the properties of the record
 * the expression yields; or as an argument of a method, standing for the
 * elements of the array the expression yields, as arguments. It holds the
 * expression, the position it is at, and its source text, for errors.
 * Evaluating it evaluates the expression and checks that the result is of the
 * type the position takes (an `array`, or for a record literal a `record`),
 * and, among a method's arguments, that the array has no hole; the
 * `Construction` or the `Access` it is in places what the result holds.
 */
export class Spread {
  /** @type {string} The position, one of {@link Spread.POSITIONS}. */
  #position;

  /** @type {string} The source text, from the `...` on. */
  #text;

  /** @type {Expression} The expression. */
  #expression;

  /**
   * Constructs an instance.
   *
   * @param {string} position The position, one of {@link Spread.POSITIONS}:
   *   `array` or `record` for an entry of a literal of that type, `argument`
   *   for an argument of a method.
   * @param {string} text The source text, from the `...` on.
   * @param {Expression} expression The expression.
   */
  constructor(position, text, expression) {
    if (!Spread.POSITIONS.includes(position)) {
      throw FabrivalArgumentError.mustBeOneOf('position', Spread.POSITIONS);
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

  /** @returns {string} The position, one of {@link Spread.POSITIONS}. */
  get position() {
    return this.#position;
  }

  /** @returns {string} The source text, from the `...` on. */
  get text() {
    return this.#text;
  }

  /**
   * Evaluates the expression in the given environment and checks that the
   * result is of the type this spread's position takes, and, for an
   * argument, that it has no hole: an argument is a value, and a hole is
   * never made one. Wraps a runtime error, from the expression or the
   * checks, in one that names the spread.
   *
   * @param {Environment} env The environment.
   * @returns {BaseFabricValue} The result, an `array`, or for a record
   *   literal's spread a `record`.
   * @throws {FabrivalRuntimeError} Thrown if the expression fails or its
   *   result is not what this spread's position takes.
   */
  evaluate(env) {
    const position = this.#position;
    const type     = (position === 'record') ? 'record' : 'array';
    const name     = `${position} spread`;

    try {
      // An expression may produce no value; anything else here always
      // produces one.
      const expression = /** @type {*} */ (this.#expression);
      const value      = (typeof expression.evaluateElseNull === 'function')
        ? expression.evaluateElseNull(env)
        : expression.evaluate(env);

      if (value === null) {
        throw FabrivalRuntimeError.noValueFor(
          `the operand of ${/^a/.test(name) ? 'an' : 'a'} ${name}`);
      } else if (value.typeName !== type) {
        throw FabrivalRuntimeError.partWrongType(name, type, value.typeName);
      } else if (position === 'argument') {
        Spread.#checkNoHole(name, /** @type {FabricArray} */ (value));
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
   * @type {ReadonlyArray<string>} The positions of a spread: an entry of an
   * array literal or of a record literal, and an argument of a method.
   */
  static POSITIONS = Object.freeze(['array', 'record', 'argument']);

  /**
   * Checks that an array has no hole. An array with none has as many
   * elements as its length, so this costs nothing then; otherwise we walk
   * its items to the first run of holes, each run being one item however
   * long it is.
   *
   * @param {string} name The spread's name, in words, for the error.
   * @param {FabricArray} array The array.
   * @throws {FabrivalRuntimeError} Thrown if it has a hole.
   */
  static #checkNoHole(name, array) {
    if (array.size === array.length) {
      return;
    }

    const items = array.items();
    let   index = 0;

    while (items.next()) {
      if (items.holeCount !== 0) {
        throw FabrivalRuntimeError.spreadHasHole(name, index);
      }

      index++;
    }
  }

  static {
    Object.freeze(this);
  }
}
