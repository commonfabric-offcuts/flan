import { FlanInternalError, FlanRuntimeError } from '@this/error';

import { Evaluation } from '#p/Evaluation';
import { TypeCheck } from '#p/TypeCheck';
import { TypedVariable } from '#p/TypedVariable';
import { Variable } from '#p/Variable';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */

/**
 * The executable form of a `VarDef`: what evaluating a declaration (`const`
 * or `let`) does, which is to evaluate its expression, which must produce a
 * value (unless the declaration is optional, where `void` binds the slot to
 * `null`), and store it into its local slot in `frame.locals`. A typed `let`
 * always stores a fresh {@link TypedVariable} cell holding its evaluated type
 * predicate; an untyped captured `let` stores a fresh {@link Variable} cell;
 * an uncaptured untyped `let` or a `const` stores the value (or `null` for
 * `void`) directly. One of the internal objects that `Translator` makes from
 * a parsed program.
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
   * @param {boolean} [boxed] Whether to box the binding in a cell
   *   (`false` by default; always `true` for a typed `let`).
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
    this.#boxed      = boxed || (mutable && (type !== null));
    this.#type       = type;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Evaluates the type (if annotated) and then the expression in the given
   * frame, checks its value against the declaration's type predicate if one
   * is present (skipping `void` on an optional declaration), and writes the
   * bound value (or a fresh {@link TypedVariable} / {@link Variable} cell)
   * into `frame.locals`.
   *
   * @param {ExecFrame} frame The activation frame.
   * @throws {FlanRuntimeError} Thrown if the type or expression fails,
   *   produces `void` when not optional, or fails the type check.
   */
  bind(frame) {
    let predicate = null;

    if (this.#type !== null) {
      try {
        predicate = this.#type.evaluateElseNull(frame);
      } catch (e) {
        throw FlanRuntimeError.withSpan(e, this.#type.span ?? this.#span);
      }
    }

    if (this.#opt) {
      let value;

      try {
        value = this.#expression.evaluateElseNull(frame);
      } catch (e) {
        throw FlanRuntimeError.withSpan(e, this.#span);
      }

      if (this.#type !== null) {
        const typeSpan = this.#type.span ?? this.#span;

        if (this.#mutable) {
          frame.locals[this.#slot] =
            new TypedVariable(predicate, value, true, typeSpan);
          return;
        }

        if (value !== null) {
          TypeCheck.check(predicate, value, typeSpan);
        }
      }

      frame.locals[this.#slot] = this.#boxed
        ? new Variable(value, true)
        : value;
      return;
    }

    const value = this.evaluate(frame);

    if (this.#type !== null) {
      const typeSpan = this.#type.span ?? this.#span;

      if (this.#mutable) {
        frame.locals[this.#slot] =
          new TypedVariable(predicate, value, false, typeSpan);
        return;
      }

      TypeCheck.check(predicate, value, typeSpan);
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
