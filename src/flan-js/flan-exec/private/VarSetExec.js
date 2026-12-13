import { FlanRuntimeError } from '@this/error';
import { VarRef } from '@this/flan-ast';

import { Evaluation } from '#p/Evaluation';

/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/Environment').Environment} Environment */

/**
 * The executable form of a `VarSet`: what evaluating an assignment does,
 * which is to evaluate its expression, which must produce a value (unless the
 * assignment is optional, where `void` may be given to a variable declared
 * optional), and give it to the variable its name is bound to. The variable
 * is shared by every environment which binds the name to it (a closure's
 * included), so all of them see the new value. One of the internal objects
 * that `Translator` makes from a parsed program.
 */
export class VarSetExec {
  /** @type {string} The name, which may be any string. */
  #name;

  /** @type {ExpressionExec} The expression. */
  #expr;

  /** @type {boolean} Whether the assignment may give the variable `void`. */
  #opt;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /**
   * @type {string} What the value is for, with its article, in the error for
   * an expression which produces none.
   */
  #use;

  /**
   * Constructs an instance.
   *
   * @param {string} name The name assigned.
   * @param {ExpressionExec} expr The assignment's expression, translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   * @param {boolean} [opt] Whether the assignment may give the variable
   *   `void` (`false` by default).
   * @param {?string} [use] What the value is for, with its article, in the
   *   error for an expression which produces none, or `null` (the default)
   *   for an assignment's.
   */
  constructor(name, expr, span, opt = false, use = null) {
    this.#name = name;
    this.#expr = expr;
    this.#span = span;
    this.#opt  = opt;
    this.#use  = use ?? VarSetExec.#VALUE_USE;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Evaluates the expression in the given environment, and gives its value
   * to the variable the name is bound to there. A runtime error carries the
   * assignment's span, if it does not have one already.
   *
   * @param {Environment} env The environment.
   * @throws {FlanRuntimeError} Thrown if the name is not bound to a
   *   variable, or the expression fails, or it produces `void` where that is
   *   not allowed: unless the assignment is optional, or the variable is
   *   not declared optional.
   */
  execute(env) {
    try {
      const variable = env.variableElseNull(this.#name);

      if (variable === null) {
        throw FlanRuntimeError.notAVariable(
          VarRef.referenceTextOf(this.#name));
      }

      if (this.#opt && variable.opt) {
        variable.value = this.#expr.evaluateElseNull(env);
      } else {
        const use = this.#opt
          ? VarSetExec.#NOT_OPT_USE
          : this.#use;

        variable.value = Evaluation.valueOf(this.#expr, env, use);
      }
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }
  }

  //
  // Static members
  //

  /**
   * @type {string} What an assignment's value is for, with its article, in
   * the error for an expression which produces none.
   */
  static #VALUE_USE = 'the value of an assignment';

  /**
   * @type {string} What an optional assignment's value is for, when its
   * variable is not declared optional, in the error for an expression which
   * produces none. (A parsed program never makes such an assignment: the
   * parser rejects it.)
   */
  static #NOT_OPT_USE =
    'the value of a variable not declared with `?`';

  static {
    Object.freeze(this);
  }
}
