import { FabrivalRuntimeError } from '@this/error';

import { Evaluation } from '#p/Evaluation';
import { LiteralExec } from '#p/LiteralExec';
import { MethodCaller } from '#p/MethodCaller';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * The executable form of a `Call`: what calling a method with its arguments
 * written one by one does. The target is evaluated, then each argument, left
 * to right, and then the method is looked up on the target's value, the
 * receiver, and called with the arguments' values (see `MethodCaller`, which
 * this shares with `ApplyExec`); the value classes do the rest of the
 * checking and throw the other runtime errors. One of the internal objects
 * that `Translator` makes from a parsed program or expression.
 */
export class CallExec {
  /** @type {ExpressionExec} The target, translated. */
  #target;

  /** @type {MethodCaller} The calling of the method. */
  #caller;

  /** @type {ReadonlyArray<ExpressionExec>} The arguments, translated. */
  #args;

  /**
   * @type {?ReadonlyArray<BaseFabricValue>} The values of the arguments, if
   * every argument is a literal (or there are none), which are then the same
   * every time; otherwise `null`.
   */
  #literalValues;

  /** @type {string} What an argument's value is for, as an error says. */
  #argumentUse;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {ExpressionExec} target The target, translated.
   * @param {string} name The name of the method.
   * @param {Array<ExpressionExec>} args The arguments, translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   */
  constructor(target, name, args, span) {
    const caller = new MethodCaller(name);

    this.#target        = target;
    this.#caller        = caller;
    this.#args          = Object.freeze([...args]);
    this.#literalValues = args.every((arg) => arg instanceof LiteralExec)
      ? Object.freeze(args.map((arg) => /** @type {LiteralExec} */ (arg).value))
      : null;
    this.#argumentUse   = Evaluation.withArticle(caller.argumentName);
    this.#span          = span;
    Object.freeze(this);
  }

  /**
   * @returns {?FlanSpan} The span an error about this call carries, or `null`
   * if it has none.
   */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates this call in the given environment. A runtime error carries the
   * span of the innermost node which has one (see
   * `FabrivalRuntimeError.withSpan()`): of the target or an argument if one of
   * those failed; of the argument the method rejected, if the method's error
   * says which (`FabrivalRuntimeError#argument`); and otherwise this call's.
   *
   * @param {Environment} env The environment.
   * @returns {?BaseFabricValue} The result, or `null` if the method produces
   *   no value.
   * @throws {FabrivalRuntimeError} Thrown if the target or an argument fails,
   *   the target produces no value, the receiver lacks the method, the count
   *   is wrong, or the method fails.
   */
  evaluateElseNull(env) {
    const caller = this.#caller;

    try {
      const receiver = caller.receiverOf(this.#target.evaluateElseNull(env));
      let   args     = this.#literalValues;

      if (args === null) {
        // The arguments' values, evaluated left to right. This is written
        // out here, rather than with a helper (`Evaluation.valueOf()`, as by
        // `map()`), so that a call evaluated within an argument (as in `n *
        // f(n - 1)`, or `return f(n - 1)`) takes no engine stack frames
        // beyond this one: see the manual's limit on recursion depth.
        const argExecs = this.#args;
        const values   = [];

        for (let i = 0; i < argExecs.length; i++) {
          const arg   = argExecs[i];
          const value = arg.evaluateElseNull(env);

          if (value === null) {
            throw FabrivalRuntimeError.withSpan(
              FabrivalRuntimeError.noValueFor(this.#argumentUse), arg.span);
          }

          values.push(value);
        }

        args = values;
      }

      const method = caller.methodFor(receiver, args.length);

      return method.apply(receiver, args);
    } catch (e) {
      throw FabrivalRuntimeError.withSpan(e, this.#spanFor(e));
    }
  }

  /**
   * Gets the span an error which arose in this call is to carry, if it has
   * none yet: the span of the argument the method rejected, if the error is
   * about one of this call's arguments and that argument has a span, and
   * otherwise this call's.
   *
   * @param {*} error The error.
   * @returns {?FlanSpan} The span.
   */
  #spanFor(error) {
    const argument = (error instanceof FabrivalRuntimeError)
      ? error.argument
      : null;

    if ((argument === null) || (argument.method !== this.#caller.name)) {
      return this.#span;
    }

    const arg = this.#args[argument.index - 1];

    return arg?.span ?? this.#span;
  }

  static {
    Object.freeze(this);
  }
}
