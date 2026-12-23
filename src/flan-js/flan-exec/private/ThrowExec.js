import {
  BaseFabricValue, FabricArray, FabricPickle, FabricRecord
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { Throw } from '@this/flan-ast';
import { FabricError } from '@this/std-core';

import { ErrorValues } from '#p/ErrorValues';
import { Evaluation } from '#p/Evaluation';

/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */

/**
 * The executable form of a `Throw`: what evaluating one does, which is to
 * evaluate its problem and then its keyword arguments, if any, and throw: an
 * `Error` as is (with no keyword arguments), or a new `Error` with the
 * pickle as its problem, the keyword arguments' `cause` and `stack`, and,
 * with no `stack` given, the stack captured here. The new `Error` is made by
 * the construction `new Error(...)` makes it with
 * (`ErrorValues.makeError()`), so a `throw` of a pickle is, by definition,
 * a `throw` of `new Error(...)`.
 */
export class ThrowExec {
  /** @type {ExpressionExec} The problem (or error). */
  #problem;

  /** @type {?ExpressionExec} The keyword arguments' expression, or `null`. */
  #keywords;

  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {ExpressionExec} problem The problem (or error).
   * @param {?ExpressionExec} keywords The keyword arguments' expression, or
   *   `null` for none.
   * @param {?FlanSpan} span The span, or `null` for none.
   */
  constructor(problem, keywords, span) {
    this.#problem  = problem;
    this.#keywords = keywords;
    this.#span     = span;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates this, which never produces a value.
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {never} Never: it throws.
   */
  evaluateElseNull(frame) {
    let error;

    try {
      error = this.#errorOf(frame);
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }

    throw error.carrier;
  }

  /**
   * Gets the `Error` to throw.
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {FabricError} The error.
   */
  #errorOf(frame) {
    const value  = Evaluation.valueOf(this.#problem, frame,
      ThrowExec.#PROBLEM_USE);
    const braced = (this.#keywords !== null);

    if ((value instanceof FabricError) && !braced) {
      return value;
    } else if (!(value instanceof FabricPickle)) {
      throw FlanRuntimeError.withSpan(
        FlanRuntimeError.throwWrongValue(value.className, braced),
        this.#problem.span);
    }

    let cause = null;
    let stack = null;

    if (braced) {
      const keywords = /** @type {ExpressionExec} */ (this.#keywords);
      const record   =
        Evaluation.valueOf(keywords, frame, ThrowExec.#KEYWORDS_USE);

      if (!(record instanceof FabricRecord)) {
        throw FlanRuntimeError.withSpan(
          FlanRuntimeError.partWrongClass(
            'keyword arguments', 'Record', record.className),
          keywords.span);
      }

      for (const key of record.keys()) {
        if (!Throw.KEYWORD_NAMES.includes(key)) {
          throw FlanRuntimeError.throwKeyword(
            BaseFabricValue.keysNotTaken(record.keys(),
              (k) => Throw.KEYWORD_NAMES.includes(k)));
        }
      }

      cause = record.getElseNull('cause');
      stack = record.getElseNull('stack');

      if ((cause !== null) && !(cause instanceof FabricError)) {
        throw FlanRuntimeError.throwCauseNotError(cause.className);
      }

      if (stack !== null) {
        if (!(stack instanceof FabricArray)) {
          throw FlanRuntimeError.throwStackNotArray(stack.className);
        }

        const why = FabricError.stackProblemElseNull(stack);

        if (why !== null) {
          throw FlanRuntimeError.throwStackNotWellFormed(why);
        }
      }
    }

    const iotaFactory = frame.iotaFactory;

    if (iotaFactory === null) {
      throw FlanArgError.mustBe('frame', 'a frame of a vat');
    }

    return ErrorValues.makeError(value, cause, stack, this.#span, iotaFactory);
  }

  //
  // Static members
  //

  /** @type {string} The use of a `throw`'s problem, for a `void` error. */
  static #PROBLEM_USE = 'the problem of a `throw`';

  /** @type {string} The use of a `throw`'s keyword arguments. */
  static #KEYWORDS_USE = 'the keyword arguments of a `throw`';

  static {
    Object.freeze(this);
  }
}
