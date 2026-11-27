import { FabrivalRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * @typedef {{ path?: string, start?: number, length?: number }} FlanSpan A
 * node's span (see the manual's page on Flan AST types).
 */

/**
 * The executable form of a `Spread`, which stands in a record construction:
 * what evaluating a spread does, which is to evaluate its expression and check
 * that the result is a `record`; the `ConstructionExec` it is in places the
 * record's properties. One of the internal objects that `Translator` makes
 * from a parsed program or expression.
 */
export class SpreadExec {
  /** @type {?FlanSpan} The node's span, or `null` if it has none. */
  #span;

  /** @type {ExpressionExec} The expression. */
  #expression;

  /**
   * Constructs an instance.
   *
   * @param {ExpressionExec} expression The spread's expression, translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   */
  constructor(expression, span) {
    this.#span       = span;
    this.#expression = expression;
    Object.freeze(this);
  }

  /**
   * @returns {?FlanSpan} The span an error about this spread carries, or
   * `null` if it has none.
   */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates the expression in the given environment and checks that the
   * result is a `record`. A runtime error from the expression or the check
   * carries the spread's span, if it does not have one already.
   *
   * @param {Environment} env The environment.
   * @returns {BaseFabricValue} The result, a `record`.
   * @throws {FabrivalRuntimeError} Thrown if the expression fails or its
   *   result is not a `record`.
   */
  evaluate(env) {
    try {
      // An expression may produce no value.
      const value = this.#expression.evaluateElseNull(env);

      if (value === null) {
        throw FabrivalRuntimeError.noValueFor('the operand of a record spread');
      } else if (value.typeName !== 'record') {
        throw FabrivalRuntimeError.partWrongType(
          'record spread', 'record', value.typeName);
      }

      return value;
    } catch (e) {
      throw FabrivalRuntimeError.withSpan(e, this.#span);
    }
  }

  static {
    Object.freeze(this);
  }
}
