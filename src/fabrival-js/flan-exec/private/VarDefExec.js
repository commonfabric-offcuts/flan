import { FabrivalRuntimeError } from '@this/error';

import { Evaluation } from '#p/Evaluation';
import { Variable } from '#x/Variable';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * The executable form of a `VarDef`: what evaluating a declaration (`const`
 * or `let`) does, which is to evaluate its expression, which must produce a
 * value (unless the declaration is optional, where `void` binds the name to
 * `void`), for the value its name is to be bound to; a mutable declaration
 * (`let`) binds the name to a new {@link Variable} holding the value, made
 * each time the declaration is evaluated. Binding the name is the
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

  /** @type {boolean} Whether the declaration is mutable (`let`). */
  #mutable;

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
   * @param {boolean} [mutable] Whether the declaration is mutable, a `let`
   *   (`false` by default).
   */
  constructor(name, expression, span, optional = false, mutable = false) {
    this.#name       = name;
    this.#span       = span;
    this.#expression = expression;
    this.#optional   = optional;
    this.#mutable    = mutable;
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

      if (this.#mutable) {
        return env.withVariable(this.#name, new Variable(value, true));
      }

      return (value === null)
        ? env.withVoid(this.#name)
        : env.with(this.#name, value);
    }

    const value = this.evaluate(env);

    return this.#mutable
      ? env.withVariable(this.#name, new Variable(value))
      : env.with(this.#name, value);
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
    const use = this.#mutable ? VarDefExec.#LET_USE : VarDefExec.#VALUE_USE;

    try {
      return Evaluation.valueOf(this.#expression, env, use);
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

  /**
   * @type {string} What a mutable declaration's value is for, with its
   * article, in the error for an expression which produces none.
   */
  static #LET_USE = 'the value of a `let`';

  static {
    Object.freeze(this);
  }
}
