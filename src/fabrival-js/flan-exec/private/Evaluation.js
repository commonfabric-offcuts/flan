import { FabrivalRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/ApplyExec').ApplyExec} ApplyExec */
/** @typedef {import('#p/CallExec').CallExec} CallExec */
/**
 * @typedef {import('#p/ConstructionExec').ConstructionExec} ConstructionExec
 */
/** @typedef {import('#p/LiteralExec').LiteralExec} LiteralExec */
/** @typedef {import('#p/VarRefExec').VarRefExec} VarRefExec */
/**
 * @typedef {import('#p/VoidWranglerExec').VoidWranglerExec} VoidWranglerExec
 */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * @typedef {{ path?: string, start?: number, length?: number }} FlanSpan A
 * node's span (see the manual's page on Flan AST types).
 */

/**
 * @typedef {LiteralExec|VarRefExec|ConstructionExec|CallExec|ApplyExec
 *   |VoidWranglerExec} ExpressionExec
 * An expression node, translated: each has `evaluateElseNull(env)`, which
 * gives its value or `null` if it produces none, and `span`, the span an
 * error about it carries.
 */

/**
 * Helpers for evaluating translated expressions where a value is required,
 * in the words of the place the expression stands in.
 */
export class Evaluation {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Evaluates an expression where a value is required: one which produces no
   * value is a runtime error, saying what the value was for, with the
   * expression's span.
   *
   * @param {ExpressionExec} exec The expression, translated.
   * @param {Environment} env The environment.
   * @param {string} use What the value is for, as the error says it, with
   *   its article (`a record key`, `the receiver of a call`).
   * @returns {BaseFabricValue} The value.
   * @throws {FabrivalRuntimeError} Thrown if the expression fails or
   *   produces no value.
   */
  static valueOf(exec, env, use) {
    const value = exec.evaluateElseNull(env);

    if (value === null) {
      throw FabrivalRuntimeError.withSpan(
        FabrivalRuntimeError.noValueFor(use), exec.span);
    }

    return value;
  }

  /**
   * Evaluates an expression for a place which takes a value of certain types
   * only (a record key, an instance tag, a hole count): as
   * {@link Evaluation.valueOf}, and a value of any other type is a runtime
   * error, with the expression's span.
   *
   * @param {ExpressionExec} exec The expression, translated.
   * @param {Environment} env The environment.
   * @param {string} name The place's name, as an error says it, without an
   *   article (`record key`).
   * @param {ReadonlyArray<string>} types The type names the place takes.
   * @returns {BaseFabricValue} The value.
   * @throws {FabrivalRuntimeError} Thrown if the expression fails, produces
   *   no value, or produces a value of another type.
   */
  static typedValueOf(exec, env, name, types) {
    const value = Evaluation.valueOf(exec, env, Evaluation.withArticle(name));

    if (!types.includes(value.typeName)) {
      throw FabrivalRuntimeError.withSpan(
        FabrivalRuntimeError.partWrongType(name, types, value.typeName),
        exec.span);
    }

    return value;
  }

  /**
   * Gets a place's name with its indefinite article.
   *
   * @param {string} name The name (`array element`).
   * @returns {string} The name with `a` or `an` before it.
   */
  static withArticle(name) {
    return /^[aeiou]/.test(name) ? `an ${name}` : `a ${name}`;
  }

  static {
    Object.freeze(this);
  }
}
