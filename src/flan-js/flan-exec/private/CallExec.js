import { FlanRuntimeError } from '@this/error';
import { Block } from '@this/flan-ast';

import { Evaluation } from '#p/Evaluation';
import { Frames } from '#p/Frames';
import { LiteralExec } from '#p/LiteralExec';
import { MethodCaller } from '#p/MethodCaller';
import { VarRefExec } from '#p/VarRefExec';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */

/**
 * @type {{ top: *, callSite: * }} The state of the chain of activations (see
 * `Frames`), held here for a call site to record itself without a lookup.
 */
const FRAMES = Frames.state;

/**
 * The executable form of a `Call`: what calling a method with its arguments
 * written one by one does. The target is evaluated, then each argument, left
 * to right, then each keyword argument, if any, in the order written, and
 * then the method is looked up on the target's value, the receiver, and
 * called with the arguments' values, the keyword arguments' as a map after
 * them (see `MethodCaller`, which this shares with `ApplyExec`); the value
 * classes do the rest of the
 * checking and throw the other runtime errors. One of the internal objects
 * that `Translator` makes from a parsed program or expression.
 */
export class CallExec {
  /**
   * @type {?ExpressionExec} The target, translated, or `null` for a call of a
   * chain of calls, which is given its target's value (see `ChainExec`).
   */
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

  /**
   * @type {?ReadonlyArray<string>} The keywords of the keyword arguments, in
   * the order written, or `null` for none.
   */
  #keywordNames;

  /**
   * @type {?ReadonlyArray<ExpressionExec>} The keyword arguments'
   * expressions, translated, parallel to {@link #keywordNames}; or `null`
   * for none.
   */
  #keywordExecs;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {?ExpressionExec} target The target, translated, or `null` for a
   *   call of a chain of calls, which is given its target's value (see
   *   `ChainExec`).
   * @param {string} name The name of the method.
   * @param {Array<ExpressionExec>} args The arguments, translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   * @param {?Array<string|ExpressionExec>} [keywords] The keyword arguments,
   *   as pairs of a keyword and its expression, translated, in the order
   *   written; or `null` (the default) for none.
   */
  constructor(target, name, args, span, keywords = null) {
    const caller = new MethodCaller(name);

    this.#target        = target;
    this.#caller        = caller;
    this.#args          = Object.freeze([...args]);
    this.#literalValues = args.every((arg) => arg instanceof LiteralExec)
      ? Object.freeze(args.map((arg) => /** @type {LiteralExec} */ (arg).value))
      : null;
    this.#span          = span;

    if (keywords === null) {
      this.#keywordNames = null;
      this.#keywordExecs = null;
    } else {
      const names = [];
      const execs = [];

      for (let i = 0; i < keywords.length; i += 2) {
        names.push(/** @type {string} */ (keywords[i]));
        execs.push(/** @type {ExpressionExec} */ (keywords[i + 1]));
      }

      this.#keywordNames = Object.freeze(names);
      this.#keywordExecs = Object.freeze(execs);
    }

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {?FlanSpan} The span an error about this call carries, or `null`
   * if it has none.
   */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates this call in the given frame. A runtime error carries the
   * span of the innermost node which has one (see
   * `FlanRuntimeError.withSpan()`): of the target or an argument if one of
   * those failed; of the argument the method rejected, if the method's error
   * says which (`FlanRuntimeError#arg`); and otherwise this call's.
   *
   * @param {ExecFrame} frame The activation frame.
   * @param {?BaseFabricValue} [targetValue] The target's value, for a call
   *   of a chain of calls, which has no target of its own (see `ChainExec`);
   *   else ignored.
   * @returns {?BaseFabricValue} The result, or `null` if the method produces
   *   `void`.
   * @throws {FlanRuntimeError} Thrown if the target or an argument fails,
   *   the target produces `void`, the receiver lacks the method, the count
   *   is wrong, or the method fails.
   */
  evaluateElseNull(frame, targetValue = null) {
    const caller = this.#caller;
    const target = this.#target;

    try {
      const receiver = caller.receiverOf((target === null)
        ? targetValue
        : target.evaluateElseNull(frame));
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
          const value = arg.evaluateElseNull(frame);

          if (value === null) {
            throw FlanRuntimeError.withSpan(
              FlanRuntimeError.voidFor(this.#argUse()), arg.span);
          }

          values.push(value);
        }

        args = values;
      }

      if (this.#keywordExecs !== null) {
        const keywords = this.#keywordsMap(frame);

        FRAMES.callSite = this.#span;
        return caller.invoke(receiver, args, keywords);
      }

      const method = caller.methodFor(receiver, args.length);

      FRAMES.callSite = this.#span;
      return method.apply(receiver, args);
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#spanFor(e));
    }
  }

  /**
   * Gets the span an error which arose in this call's target is to carry, if
   * it has none yet, as this call gives it to such an error: for a call of a
   * chain of calls, whose target's errors arise outside it (see `ChainExec`).
   *
   * @param {*} error The error.
   * @returns {?FlanSpan} The span.
   */
  spanForTargetError(error) {
    return this.#spanFor(error);
  }

  /**
   * Gets what an argument of this call is for, as the error for one which
   * produces `void` says: as {@link MethodCaller#argUseOf} has it, except
   * that a call of a breaker's `break` through the breaker's name (as an
   * escape is written, `return <value>` and the like) is an escape's value.
   * For an error being made only.
   *
   * @returns {string} What the argument is for.
   */
  #argUse() {
    const name   = this.#caller.name;
    const target = this.#target;

    return ((name === Block.BREAK_METHOD) && (target instanceof VarRefExec)
        && target.name.startsWith(Block.breakerNameOf('')))
      ? MethodCaller.escapeValueUse()
      : MethodCaller.argUseOf(name);
  }

  /**
   * Evaluates the keyword arguments' expressions, in the order written, after
   * the positional arguments (as written, they come after those).
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {Map<string, BaseFabricValue>} The keyword arguments, from each
   *   keyword to its value.
   * @throws {FlanRuntimeError} Thrown if an expression fails or produces
   *   `void`.
   */
  #keywordsMap(frame) {
    const names = /** @type {ReadonlyArray<string>} */ (this.#keywordNames);
    const execs =
      /** @type {ReadonlyArray<ExpressionExec>} */ (this.#keywordExecs);
    const map   = new Map();

    for (let i = 0; i < execs.length; i++) {
      const exec  = execs[i];
      const value = exec.evaluateElseNull(frame);

      if (value === null) {
        throw FlanRuntimeError.withSpan(
          FlanRuntimeError.voidFor(CallExec.#KEYWORD_ARG_USE), exec.span);
      }

      map.set(names[i], value);
    }

    return map;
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
    const errorArg = (error instanceof FlanRuntimeError)
      ? error.arg
      : null;

    if ((errorArg === null) || (errorArg.method !== this.#caller.name)) {
      return this.#span;
    }

    const arg = this.#args[errorArg.index - 1];

    return arg?.span ?? this.#span;
  }

  //
  // Static members
  //

  /** @type {string} What a keyword argument's value is for, in an error. */
  static #KEYWORD_ARG_USE = Evaluation.withArticle('keyword argument');

  static {
    Object.freeze(this);
  }
}
