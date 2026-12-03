import { FabrivalRuntimeError } from '@this/error';

import { Evaluation } from '#p/Evaluation';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * The executable form of a `VarDef`: what evaluating a `const`
 * declaration does, which is to evaluate its expression, which must produce a
 * value (unless the declaration is optional, where `void` binds the name to
 * `void`), for the value its name is to be bound to. Binding the name is the
 * work of whatever runs the statements (`StatementSequenceExec`), since the
 * binding is for the statements which follow this one and not for this one. One
 * of the internal objects that `Translator` makes from a parsed program.
 */
export class VarDefExec {
  /** @type {string} The name, which may be any string. */
  #name;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /** @type {ExpressionExec} The expression. */
  #expression;

  /** @type {boolean} Whether the name may be bound to `void`. */
  #optional;

  /**
   * Constructs an instance.
   *
   * @param {string} name The name declared.
   * @param {ExpressionExec} expression The declaration's expression,
   *   translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   * @param {boolean} [optional] Whether the name may be bound to `void`
   *   (`false` by default).
   */
  constructor(name, expression, span, optional = false) {
    this.#name       = name;
    this.#span       = span;
    this.#expression = expression;
    this.#optional   = optional;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  /**
   * Evaluates the expression in the given environment, and binds the name to
   * its value (see {@link #evaluate}).
   *
   * @param {Environment} env The environment.
   * @returns {Environment} That environment with the name bound, for the
   *   statements after the declaration.
   * @throws {FabrivalRuntimeError} Thrown if the expression fails or, unless
   *   the declaration is optional, produces `void`.
   */
  bind(env) {
    if (this.#optional) {
      let value;

      try {
        value = this.#expression.evaluateElseNull(env);
      } catch (e) {
        throw FabrivalRuntimeError.withSpan(e, this.#span);
      }

      return (value === null)
        ? env.withVoid(this.#name)
        : env.with(this.#name, value);
    }

    return env.with(this.#name, this.evaluate(env));
  }

  /**
   * Evaluates the expression in the given environment, for the value the name
   * is to be bound to. An expression which produces `void` is an error
   * located at the expression. A runtime error carries the declaration's
   * span, if it does not have one already.
   *
   * @param {Environment} env The environment.
   * @returns {BaseFabricValue} The value.
   * @throws {FabrivalRuntimeError} Thrown if the expression fails or produces
   *   `void`.
   */
  evaluate(env) {
    try {
      return Evaluation.valueOf(this.#expression, env, VarDefExec.#VALUE_USE);
    } catch (e) {
      throw FabrivalRuntimeError.withSpan(e, this.#span);
    }
  }

  //
  // Static members
  //

  /**
   * @type {string} What a declaration's value is for, with its article, in
   * the error for an expression which produces none.
   */
  static #VALUE_USE = 'the value of a `const`';

  static {
    Object.freeze(this);
  }
}
