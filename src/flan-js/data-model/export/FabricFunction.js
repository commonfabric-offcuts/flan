import { FlanArgError, FlanRuntimeError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricClass } from '#x/FabricClass';
import { FabricObject } from '#x/FabricObject';
import { FabricSymbol } from '#x/FabricSymbol';

/** @typedef {import('#x/FabricIota').FabricIota} FabricIota */

/**
 * @typedef {(...args: Array<*>) => ?BaseFabricValue}
 * FunctionBody The JS function which a function calls: it takes the
 * positional arguments, and returns the result, or `null` if the call
 * produces `void`. A function with keyword parameters, or with a keyword rest
 * parameter, calls it with one more argument after those: the keyword
 * arguments the call gave, a `Map` from each keyword's name to its value
 * (empty if it gave none).
 */

/**
 * @typedef {{ key: string, opt: boolean }} KeywordParam
 * A keyword parameter of a function: the keyword's name, and whether a call
 * may leave it out.
 */

/**
 * A function, per the manual's runtime chapter: an object that can be
 * called, which is to say a value of type `object` of the class which has the
 * method `op ()`. Besides the `iota` every object has, it has an arity, the
 * number of arguments a call must give, or, for one with optional or rest
 * parameters, the fewest it may give; one with optional parameters and no
 * rest parameter may be given up to that many more. What a call does is a
 * JS function, the body.
 */
export class FabricFunction extends FabricObject {
  /** @type {number} How many arguments a call takes. */
  #arity;

  /** @type {FunctionBody} Function that a call runs. */
  #body;

  /**
   * @type {boolean} Whether a call may give more arguments than the arity,
   * for a function with a rest parameter.
   */
  #hasRest;

  /**
   * @type {number} How many more arguments than the arity a call may give,
   * for a function with optional parameters (and no rest parameter).
   */
  #optCount;

  /**
   * @type {?ReadonlyArray<KeywordParam>} The keyword parameters, or `null`
   * for a function which has none and no keyword rest parameter.
   */
  #keywords;

  /**
   * @type {boolean} Whether a call may give keywords that are not among the
   * keyword parameters, for a function with a keyword rest parameter.
   */
  #hasKeywordRest;

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The function's `iota`.
   * @param {number} arity How many arguments a call takes, a non-negative
   *   integer.
   * @param {FunctionBody} body Function that a call runs.
   * @param {boolean} [hasRest] Whether a call may give more arguments than
   *   `arity`, which is then the fewest it may give; default `false`.
   * @param {number} [optCount] How many more arguments than `arity` a
   *   call may give, for a function with that many optional parameters, a
   *   non-negative integer; default `0`. Of no effect with `hasRest`.
   * @param {?ReadonlyArray<KeywordParam>} [keywords] The keyword parameters,
   *   with no keyword twice; or `null` (the default) for none, as for an
   *   empty array.
   * @param {boolean} [hasKeywordRest] Whether a call may give keywords that
   *   are not among `keywords`, for a function with a keyword rest
   *   parameter; default `false`.
   */
  constructor(iota, arity, body, hasRest = false, optCount = 0,
      keywords = null, hasKeywordRest = false) {
    super(iota);

    if (!Number.isInteger(arity) || (arity < 0)) {
      throw FlanArgError.mustBe('arity', 'non-negative integer');
    } else if (typeof body !== 'function') {
      throw FlanArgError.mustBe('body', 'function');
    } else if (typeof hasRest !== 'boolean') {
      throw FlanArgError.mustBe('hasRest', 'boolean');
    } else if (!Number.isInteger(optCount) || (optCount < 0)) {
      throw FlanArgError.mustBe('optCount',
        'non-negative integer');
    } else if (typeof hasKeywordRest !== 'boolean') {
      throw FlanArgError.mustBe('hasKeywordRest', 'boolean');
    }

    const theKeywords = FabricFunction.#checkKeywords(keywords)
      ?? (hasKeywordRest ? FabricFunction.#NO_KEYWORDS : null);

    this.#arity         = arity;
    this.#body          = body;
    this.#hasRest       = hasRest;
    this.#optCount = optCount;
    this.#keywords      = theKeywords;
    this.#hasKeywordRest = hasKeywordRest;
  }

  //
  // Instance members
  //

  /**
   * @returns {number} How many arguments a call takes, or, for a function
   * with a rest parameter, the fewest it may give.
   */
  get arity() {
    return this.#arity;
  }

  /**
   * @returns {boolean} Whether a call may give more arguments than
   * {@link #arity}: whether the function has a rest parameter.
   */
  get hasRest() {
    return this.#hasRest;
  }

  /**
   * @returns {boolean} Whether a call may give keywords that are not among
   * {@link #keywords}: whether the function has a keyword rest parameter.
   */
  get hasKeywordRest() {
    return this.#hasKeywordRest;
  }

  /**
   * @returns {ReadonlyArray<KeywordParam>} The keyword parameters, in order:
   * empty if the function has none.
   */
  get keywords() {
    return this.#keywords ?? FabricFunction.#NO_KEYWORDS;
  }

  /**
   * @returns {number} How many more arguments than {@link #arity} a call may
   * give, for a function with optional parameters: `0` if it has none.
   */
  get optCount() {
    return this.#optCount;
  }

  /**
   * Calls this function.
   *
   * @param {ReadonlyArray<BaseFabricValue>} args The positional arguments.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, from each keyword's name to its value; or `null` (the
   *   default) for none.
   * @returns {?BaseFabricValue} The result, or `null` if the call produces
   *   `void`.
   * @throws {FlanRuntimeError} Thrown if the arguments are not as many as
   *   the function takes, if a keyword is not one it takes or one it requires
   *   is missing, or by the call itself.
   */
  call(args, keywords = null) {
    this.#checkCount(args.length);

    const result = (this.#keywords === null)
      ? this.#bodyWithoutKeywords(args, keywords)
      : this.#body(...args, this.#checkedKeywords(keywords));

    return (result === null) ? null : BaseFabricValue.mustBeValue(result);
  }

  /**
   * Applies the model method `op ()`, which a call `f(...)` calls: calls
   * this function with the arguments. It takes any number of arguments
   * (see `BaseFabricValue._prot_variadic()`), since how many a call takes is
   * a matter of the function, which checks the count itself; and any keyword
   * arguments (see `BaseFabricValue._prot_keywordArgs()`), which the
   * runtime passes, if the call gives any, as a `Map` after the positional
   * ones, and which the function checks itself too. It does what
   * {@link #call} does, written out rather than calling it, so that a call
   * takes one engine stack frame fewer: see the manual's limit on recursion
   * depth.
   *
   * @param {...*} args The positional arguments, then the keyword arguments
   *   if the call gives any.
   * @returns {?BaseFabricValue} The result, or `null` for `void`.
   */
  ['_model_op ()'](...args) {
    // The keyword arguments, if any, are last, and are a `Map`, which no
    // positional argument (a value) is.
    const keywords = (args.at(-1) instanceof Map) ? args.pop() : null;

    this.#checkCount(args.length);

    const result = (this.#keywords === null)
      ? this.#bodyWithoutKeywords(args, keywords)
      : this.#body(...args, this.#checkedKeywords(keywords));

    return (result === null) ? null : BaseFabricValue.mustBeValue(result);
  }

  /**
   * @returns {FabricSymbol} The model method `get name`: the function's name,
   * as a `symbol`, or `(anonymous)` for an anonymous one.
   */
  ['_model_get name']() {
    return new FabricSymbol(this.name ?? FabricObject.ANONYMOUS_NAME);
  }

  /**
   * Calls the body of this function, which has no keyword parameters, with
   * positional arguments, checking that the call gave no keyword arguments.
   *
   * @param {ReadonlyArray<BaseFabricValue>} args The positional arguments.
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @returns {?BaseFabricValue} What the body returns.
   * @throws {FlanRuntimeError} Thrown if there are keyword arguments.
   */
  #bodyWithoutKeywords(args, keywords) {
    if ((keywords !== null) && (keywords.size !== 0)) {
      throw FlanRuntimeError.functionNoKeyword(this.name,
        /** @type {string} */ (keywords.keys().next().value));
    }

    return this.#body(...args);
  }

  /**
   * Checks the keyword arguments of a call against this function's keyword
   * parameters (or keyword rest parameter, which it has): each must be one of
   * them, unless the function has a keyword rest parameter, and each one
   * which is not optional must be given.
   *
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @returns {ReadonlyMap<string, BaseFabricValue>} The keyword arguments,
   *   as a map (empty for none).
   * @throws {FlanRuntimeError} Thrown if a keyword is not one of the
   *   parameters (for a function with no keyword rest parameter), or a
   *   required one is missing.
   */
  #checkedKeywords(keywords) {
    const params = /** @type {ReadonlyArray<KeywordParam>} */ (this.#keywords);
    const given  = keywords ?? FabricFunction.#EMPTY_MAP;

    if (!this.#hasKeywordRest) {
      for (const key of given.keys()) {
        if (!params.some((p) => (p.key === key))) {
          throw FlanRuntimeError.functionNoKeyword(this.name, key);
        }
      }
    }

    for (const p of params) {
      if (!p.opt && !given.has(p.key)) {
        throw FlanRuntimeError.functionMissingKeyword(this.name, p.key);
      }
    }

    return given;
  }

  /**
   * Checks a count of arguments against what this function takes.
   *
   * @param {number} count The count.
   * @throws {FlanRuntimeError} Thrown if this function does not take
   *   that many.
   */
  #checkCount(count) {
    if (this.#hasRest) {
      if (count < this.#arity) {
        throw FlanRuntimeError.functionArgCountAtLeast(
          this.name, this.#arity, count);
      }
    } else if (this.#optCount !== 0) {
      const most = this.#arity + this.#optCount;

      if ((count < this.#arity) || (count > most)) {
        throw FlanRuntimeError.functionArgCountRange(
          this.name, this.#arity, most, count);
      }
    } else if (count !== this.#arity) {
      throw FlanRuntimeError.functionArgCount(
        this.name, this.#arity, count);
    }
  }


  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'Function';

  /** @type {FabricClass} The class of these objects, `Function`. */
  static CLASS = FabricClass.define('Function', -8n);

  /**
   * @type {ReadonlyMap<string, BaseFabricValue>} An empty map, for a call
   * which gives no keyword arguments to a function with keyword parameters.
   * Never changed.
   */
  static #EMPTY_MAP = new Map();

  /** @type {ReadonlyArray<KeywordParam>} No keyword parameters. */
  static #NO_KEYWORDS = Object.freeze([]);

  /**
   * Checks that a method argument is a function, for a method which calls
   * the function it is given (such as `forEach`).
   *
   * @param {string} method The method name, without the dot.
   * @param {number} index Which argument (1-based).
   * @param {BaseFabricValue} value The argument.
   * @returns {FabricFunction} The argument, as a function.
   * @throws {FlanRuntimeError} Thrown if it is not a function.
   */
  static mustBeFunctionArg(method, index, value) {
    // A program's value, so checked: what it is is not known by construction.
    if (value instanceof FabricFunction) {
      return value;
    }

    const actualClass =
      (value instanceof FabricObject) ? value.className : null;

    throw FlanRuntimeError.methodArgClass(
      method, index, 'Function', value.typeName, actualClass);
  }

  /**
   * Checks the keyword parameters given to the constructor, and makes the
   * frozen copy an instance keeps.
   *
   * @param {*} keywords The keyword parameters, or `null`.
   * @returns {?ReadonlyArray<KeywordParam>} The copy, or `null` for none.
   */
  static #checkKeywords(keywords) {
    if ((keywords === null) || (Array.isArray(keywords)
        && (keywords.length === 0))) {
      return null;
    }

    const what = 'array of `{ key: string, opt: boolean }`, '
      + 'no key twice, or null';

    if (!Array.isArray(keywords)) {
      throw FlanArgError.mustBe('keywords', what);
    }

    const keys = new Set();

    return Object.freeze(keywords.map((k) => {
      const { key, opt } = k ?? {};

      if ((typeof key !== 'string') || (typeof opt !== 'boolean')
          || keys.has(key)) {
        throw FlanArgError.mustBe('keywords', what);
      }

      keys.add(key);

      return Object.freeze({ key, opt });
    }));
  }

  static {
    this._prot_variadic('op ()');
    this._prot_keywordArgs('op ()', null);
    Object.freeze(this);
  }
}
