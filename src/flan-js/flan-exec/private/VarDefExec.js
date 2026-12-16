import { FabricClass } from '@this/data-model';
import { FlanInternalError, FlanRuntimeError } from '@this/error';

import { Evaluation } from '#p/Evaluation';
import { Frames } from '#p/Frames';
import { MethodCaller } from '#p/MethodCaller';
import { Variable } from '#p/Variable';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */

/**
 * The executable form of a `VarDef`: what evaluating a declaration (`const`
 * or `let`) does, which is to evaluate its expression, which must produce a
 * value (unless the declaration is optional, where `void` binds the slot to
 * `null`), and store it into its local slot in `frame.locals`. A captured
 * mutable declaration (`let` captured by a nested function or class) stores a
 * fresh {@link Variable} cell each time it is evaluated; an uncaptured `let`
 * or a `const` stores the value (or `null` for `void`) directly. One of the
 * internal objects that `Translator` makes from a parsed program.
 */
export class VarDefExec {
  /** @type {number} The local slot index in `frame.locals`. */
  #slot;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /** @type {ExpressionExec} The expression. */
  #expression;

  /** @type {boolean} Whether the name may be bound to `void`. */
  #opt;

  /** @type {boolean} Whether the declaration is mutable (`let`). */
  #mutable;

  /**
   * @type {boolean} Whether the declaration allocates a {@link Variable} cell
   * (`true` only for a mutable `let` captured by a nested function or class).
   */
  #boxed;

  /**
   * @type {?ExpressionExec} The type predicate expression, or `null` if the
   * declaration has no type annotation.
   */
  #type;

  /**
   * Constructs an instance.
   *
   * @param {number} slot The local slot index in `frame.locals`.
   * @param {ExpressionExec} expression The declaration's expression,
   *   translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   * @param {boolean} [opt] Whether the name may be bound to `void`
   *   (`false` by default).
   * @param {boolean} [mutable] Whether the declaration is mutable, a `let`
   *   (`false` by default).
   * @param {boolean} [boxed] Whether to box the binding in a {@link Variable}
   *   cell (`false` by default).
   * @param {?ExpressionExec} [type] The translated type predicate expression,
   *   or `null` (the default) for none.
   */
  constructor(slot, expression, span, opt = false, mutable = false,
      boxed = false, type = null) {
    this.#slot       = slot;
    this.#span       = span;
    this.#expression = expression;
    this.#opt        = opt;
    this.#mutable    = mutable;
    this.#boxed      = boxed;
    this.#type       = type;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Evaluates the expression in the given frame, checks its value against the
   * declaration's type predicate if one is present (skipping `void` on an
   * optional declaration), and writes the bound value (or a fresh
   * {@link Variable} cell, when boxed) into `frame.locals`.
   *
   * @param {ExecFrame} frame The activation frame.
   * @throws {FlanRuntimeError} Thrown if the expression fails, produces `void`
   *   when not optional, or fails the type check.
   */
  bind(frame) {
    if (this.#opt) {
      let value;

      try {
        value = this.#expression.evaluateElseNull(frame);
      } catch (e) {
        throw FlanRuntimeError.withSpan(e, this.#span);
      }

      if ((value !== null) && (this.#type !== null)) {
        this.#checkType(frame, value);
      }

      frame.locals[this.#slot] = this.#boxed
        ? new Variable(value, true)
        : value;
      return;
    }

    const value = this.evaluate(frame);

    if (this.#type !== null) {
      this.#checkType(frame, value);
    }

    frame.locals[this.#slot] = this.#boxed ? new Variable(value) : value;
  }

  /**
   * Evaluates the expression in the given frame, for the value the slot is to
   * hold. An expression which produces `void` is an error located at the
   * expression. A runtime error carries the declaration's span, if it does not
   * have one already.
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {BaseFabricValue} The value.
   * @throws {FlanRuntimeError} Thrown if the expression fails or produces
   *   `void`.
   */
  evaluate(frame) {
    const use = this.#mutable ? VarDefExec.#LET_USE : VarDefExec.#VALUE_USE;

    try {
      return Evaluation.valueOf(this.#expression, frame, use);
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }
  }

  /**
   * Promotes this mutable declaration from an unboxed local value to a
   * {@link Variable} cell, called by `LexicalScope` during translation when a
   * nested closure captures the binding.
   */
  promoteToCell() {
    if (!this.#mutable) {
      throw FlanInternalError.unexpectedState(
        'cannot promote non-mutable `VarDefExec` to a cell');
    }

    this.#boxed = true;
  }

  /**
   * Checks a declaration's value against its type predicate. Uses the
   * `FabricClass` fast path for classes and calls `.assertAccepts(value)`
   * otherwise; runtime errors are located at the type annotation's span.
   *
   * @param {ExecFrame} frame The activation frame.
   * @param {BaseFabricValue} value The value to check.
   */
  #checkType(frame, value) {
    const type      = /** @type {ExpressionExec} */ (this.#type);
    const span      = type.span ?? this.#span;
    const predicate = type.evaluateElseNull(frame);

    if (predicate === null) {
      throw FlanRuntimeError.withSpan(
        FlanRuntimeError.voidFor(VarDefExec.#PREDICATE_USE),
        span);
    }

    // Fast path for a class (built-in or user-defined): `Class.assertAccepts`
    // cannot be overridden, so `isInstance` agrees with `assertAccepts` and
    // throws the same `NotAccepted` error directly.
    if (predicate instanceof FabricClass) {
      if (!predicate.isInstance(value)) {
        throw FlanRuntimeError.withSpan(
          FlanRuntimeError.notAccepted(
            predicate.classNameString, value.className),
          span);
      }

      return;
    }

    try {
      const method = VarDefExec.#ASSERT_ACCEPTS.methodFor(predicate, 1);

      Frames.state.callSite = span;
      method.call(predicate, value);
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, span);
    }
  }

  //
  // Static members
  //

  /** @type {MethodCaller} Caller for a type predicate's `assertAccepts`. */
  static #ASSERT_ACCEPTS = new MethodCaller('assertAccepts');

  /**
   * @type {string} What a type predicate expression is for, in the error for
   * one which produces `void`.
   */
  static #PREDICATE_USE = 'the receiver of a method call';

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
