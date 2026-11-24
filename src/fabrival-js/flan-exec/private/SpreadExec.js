import { FabrivalRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricArray} FabricArray */
/** @typedef {import('#p/ExpressionExec').ExpressionExec} ExpressionExec */
/** @typedef {import('@this/flan-ast').Spread} Spread */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * The executable form of a `Spread`: what evaluating a spread does, which is
 * to evaluate its expression and check that the result is of the type its
 * position takes, and, among a method's arguments, that it has no hole; the
 * `ConstructionExec` or the `AccessExec` it is in places what the result
 * holds. One of the internal objects that `Translator` makes from a parsed
 * expression.
 */
export class SpreadExec {
  /** @type {string} The position, one of `Spread.POSITIONS`. */
  #position;

  /** @type {string} The source text, from the `...` on. */
  #text;

  /** @type {ExpressionExec} The expression. */
  #expression;

  /**
   * Constructs an instance.
   *
   * @param {Spread} spread The spread.
   * @param {ExpressionExec} expression The spread's expression, translated.
   */
  constructor(spread, expression) {
    this.#position   = spread.position;
    this.#text       = spread.text;
    this.#expression = expression;
    Object.freeze(this);
  }

  //
  // Instance members
  //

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
      // An expression may produce no value.
      const value = this.#expression.evaluateElseNull(env);

      if (value === null) {
        throw FabrivalRuntimeError.noValueFor(
          `the operand of ${/^a/.test(name) ? 'an' : 'a'} ${name}`);
      } else if (value.typeName !== type) {
        throw FabrivalRuntimeError.partWrongType(name, type, value.typeName);
      } else if (position === 'argument') {
        SpreadExec.#checkNoHole(name, /** @type {FabricArray} */ (value));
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
