import { FabrivalRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricArray} FabricArray */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#x/Environment').Environment} Environment */
/**
 * @typedef {{ path?: string, start?: number, length?: number }} FlanSpan A
 * node's span (see the manual's page on Flan AST types).
 */

/**
 * The executable form of a `Spread`: what evaluating a spread does, which is
 * to evaluate its expression and check that the result is of the type its
 * place takes, and, among a call's arguments, that it has no hole; the
 * `ConstructionExec` or the `CallExec` it is in places what the result
 * holds. Its place is where the spread stands: in a record construction, or
 * among a call's arguments. One of the internal objects
 * that `Translator` makes from a parsed program or expression.
 */
export class SpreadExec {
  /**
   * @type {string} The place, one of {@link SpreadExec.PLACES}: `record` or
   * `argument`.
   */
  #place;

  /** @type {?FlanSpan} The node's span, or `null` if it has none. */
  #span;

  /** @type {ExpressionExec} The expression. */
  #expression;

  /**
   * Constructs an instance.
   *
   * @param {string} place Where the spread stands, one of
   *   {@link SpreadExec.PLACES}.
   * @param {ExpressionExec} expression The spread's expression, translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   */
  constructor(place, expression, span) {
    this.#place      = place;
    this.#span       = span;
    this.#expression = expression;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {?FlanSpan} The span an error about this spread carries, or
   * `null` if it has none.
   */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates the expression in the given environment and checks that the
   * result is of the type this spread's place takes, and, for an
   * argument, that it has no hole: an argument is a value, and a hole is
   * never made one. A runtime error from the expression or the checks
   * carries the spread's span, if it does not have one already.
   *
   * @param {Environment} env The environment.
   * @returns {BaseFabricValue} The result: among arguments an `array`, and
   *   in a record construction a `record`.
   * @throws {FabrivalRuntimeError} Thrown if the expression fails or its
   *   result is not what this spread's place takes.
   */
  evaluate(env) {
    const place = this.#place;
    const type  = (place === 'record') ? 'record' : 'array';
    const name  = `${place} spread`;

    try {
      // An expression may produce no value.
      const value = this.#expression.evaluateElseNull(env);

      if (value === null) {
        throw FabrivalRuntimeError.noValueFor(
          `the operand of ${/^a/.test(name) ? 'an' : 'a'} ${name}`);
      } else if (value.typeName !== type) {
        throw FabrivalRuntimeError.partWrongType(name, type, value.typeName);
      } else if (place === 'argument') {
        SpreadExec.#checkNoHole(name, /** @type {FabricArray} */ (value));
      }

      return value;
    } catch (e) {
      throw FabrivalRuntimeError.withSpan(e, this.#span);
    }
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} The places a spread may stand: an entry of
   * a record construction, and an argument of a call.
   */
  static PLACES = Object.freeze(['record', 'argument']);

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
