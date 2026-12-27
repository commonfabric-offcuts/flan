import { FabricPickle } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */

/**
 * A `throw`, per the manual's page on `try` and `throw`: an expression which
 * evaluates its problem and then its keyword arguments, if any, and then throws
 * an error, never producing a value. With no keyword arguments, an `Error` is
 * thrown as is, and a pickle becomes the problem of a new `Error`; with them
 * (the braced form, `throw { <problem>, cause: <c>, stack: <s> }`), the problem
 * must be a pickle, and the keyword arguments give the new `Error`'s cause and
 * stack. Make one with {@link Throw.of}.
 *
 * As a value, it is the pickle `core.flan.ast.Throw@1 { problem, keywords
 * }`, `keywords` only if there are keyword arguments: an expression which
 * produces a record of them (as a call's message made as it runs has), so
 * that every form of keyword argument, `?`-marked ones included, has its
 * meaning.
 */
export class Throw extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {FlanExpression} The problem (or the error to re-throw). */
  #problem;

  /**
   * @type {?FlanExpression} The keyword arguments' expression, or `null`
   * for none.
   */
  #keywords;

  /**
   * Constructs an instance. Use {@link Throw.of} rather than calling this
   * directly.
   *
   * @param {FlanExpression} problem The problem, or the error to re-throw.
   * @param {?FlanExpression} [keywords] The keyword arguments' expression,
   *   or `null` (the default) for none.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(problem, keywords = null, span = null) {
    if (!AstPayload.isExpression(problem)) {
      throw FlanArgError.mustBe('problem', Throw.#EXPRESSION);
    } else if ((keywords !== null) && !AstPayload.isExpression(keywords)) {
      throw FlanArgError.mustBe('keywords', Throw.#EXPRESSION);
    }

    const theSpan = AstPayload.spanOf(span);

    /** @type {Array<[string, *]>} */
    const fields = [['problem', problem]];

    if (keywords !== null) {
      fields.push(['keywords', keywords]);
    }

    super(Throw.TAG, AstPayload.payload(fields, theSpan));

    this.#problem  = problem;
    this.#keywords = keywords;
    this.#span     = theSpan;
  }

  //
  // Instance members
  //

  /**
   * @returns {?FlanExpression} The keyword arguments' expression, or `null`
   * for none.
   */
  get keywords() {
    return this.#keywords;
  }

  /** @returns {'throw'} The kind of node this is. */
  get kind() {
    return 'throw';
  }

  /** @returns {FlanExpression} The problem, or the error to re-throw. */
  get problem() {
    return this.#problem;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /** @type {string} The word which begins a `throw`. */
  static KEYWORD = 'throw';

  /** @type {ReadonlyArray<string>} The keyword arguments a `throw` takes. */
  static KEYWORD_NAMES = Object.freeze(['cause', 'stack']);

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Throw');

  /** @type {string} What each part must be, for argument errors. */
  static #EXPRESSION = AstPayload.EXPRESSION_TYPES;

  /**
   * Makes a pickle.
   *
   * @param {FlanExpression} problem The problem, or the error to re-throw.
   * @param {?FlanExpression} [keywords] The keyword arguments' expression,
   *   or `null` (the default) for none.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {Throw} The instance.
   */
  static of(problem, keywords = null, span = null) {
    return new Throw(problem, keywords, span);
  }

  static {
    Object.freeze(this);
  }
}
