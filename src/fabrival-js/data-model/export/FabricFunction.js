import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricClass } from '#x/FabricClass';
import { FabricObject } from '#x/FabricObject';

/** @typedef {import('#x/FabricArray').FabricArray} FabricArray */
/** @typedef {import('#x/FabricIota').FabricIota} FabricIota */

/**
 * @typedef {(...args: Array<BaseFabricValue>) => ?BaseFabricValue}
 * FunctionBody The JS function which a function calls: it takes the
 * arguments, as many as the function's arity, and returns the result, or
 * `null` if the call produces `void`.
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
  #optionalCount;

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The function's `iota`.
   * @param {number} arity How many arguments a call takes, a non-negative
   *   integer.
   * @param {FunctionBody} body Function that a call runs.
   * @param {boolean} [hasRest] Whether a call may give more arguments than
   *   `arity`, which is then the fewest it may give; default `false`.
   * @param {number} [optionalCount] How many more arguments than `arity` a
   *   call may give, for a function with that many optional parameters, a
   *   non-negative integer; default `0`. Of no effect with `hasRest`.
   */
  constructor(iota, arity, body, hasRest = false, optionalCount = 0) {
    super(iota);

    if (!Number.isInteger(arity) || (arity < 0)) {
      throw FabrivalArgumentError.mustBe('arity', 'non-negative integer');
    } else if (typeof body !== 'function') {
      throw FabrivalArgumentError.mustBe('body', 'function');
    } else if (typeof hasRest !== 'boolean') {
      throw FabrivalArgumentError.mustBe('hasRest', 'boolean');
    } else if (!Number.isInteger(optionalCount) || (optionalCount < 0)) {
      throw FabrivalArgumentError.mustBe('optionalCount',
        'non-negative integer');
    }

    this.#arity         = arity;
    this.#body          = body;
    this.#hasRest       = hasRest;
    this.#optionalCount = optionalCount;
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
   * @returns {number} How many more arguments than {@link #arity} a call may
   * give, for a function with optional parameters: `0` if it has none.
   */
  get optionalCount() {
    return this.#optionalCount;
  }

  /**
   * Calls this function.
   *
   * @param {ReadonlyArray<BaseFabricValue>} args The arguments.
   * @returns {?BaseFabricValue} The result, or `null` if the call produces
   *   `void`.
   * @throws {FabrivalRuntimeError} Thrown if the arguments are not as many as
   *   the function takes, or by the call itself.
   */
  call(args) {
    this.#checkCount(args.length);

    const result = this.#body(...args);

    return (result === null) ? null : BaseFabricValue.mustBeValue(result);
  }

  /**
   * Applies the model method `op ()`, which a call `f(...)` calls: calls
   * this function with the arguments. It takes any number of arguments
   * (see `BaseFabricValue._prot_variadic()`), since how many a call takes is
   * a matter of the function, which checks the count itself. It does what
   * {@link #call} does, written out rather than calling it, so that a call
   * takes one engine stack frame fewer: see the manual's limit on recursion
   * depth.
   *
   * @param {...BaseFabricValue} args The arguments.
   * @returns {?BaseFabricValue} The result, or `null` for `void`.
   */
  ['_model_op ()'](...args) {
    this.#checkCount(args.length);

    const result = this.#body(...args);

    return (result === null) ? null : BaseFabricValue.mustBeValue(result);
  }

  /**
   * Applies the model method `apply`: calls this function with the elements
   * of an array as the arguments, in order, as a call `f(...)` with that
   * many arguments would. The array may not have a hole, since a hole is no
   * argument; the count is then the function's to check, as for any call.
   *
   * @param {BaseFabricValue} args The arguments, as an array.
   * @returns {?BaseFabricValue} The result, or `null` for `void`.
   * @throws {FabrivalRuntimeError} Thrown if `args` is not an array or has a
   *   hole, or by the call (see {@link #call}).
   */
  _model_apply(args) {
    // A program's value, so checked: what it is is not known by construction.
    // By type name, since `FabricArray` imports this class (for `forEach`).
    if (args.typeName !== 'array') {
      throw FabrivalRuntimeError.methodArgumentType(
        'apply', 1, 'array', args.typeName);
    }

    // Walk the items: each element, and each run of holes as one item. An
    // array without holes has only elements, so the index is the element's.
    const values = [];
    const items  = /** @type {FabricArray} */ (args).items();

    while (items.next()) {
      if (items.holeCount !== 0) {
        throw FabrivalRuntimeError.methodArgumentHole(
          'apply', 1, values.length);
      }

      values.push(/** @type {BaseFabricValue} */ (items.element));
    }

    return this.call(values);
  }

  /**
   * Checks a count of arguments against what this function takes.
   *
   * @param {number} count The count.
   * @throws {FabrivalRuntimeError} Thrown if this function does not take
   *   that many.
   */
  #checkCount(count) {
    if (this.#hasRest) {
      if (count < this.#arity) {
        throw FabrivalRuntimeError.functionArgumentCountAtLeast(
          this.name, this.#arity, count);
      }
    } else if (this.#optionalCount !== 0) {
      const most = this.#arity + this.#optionalCount;

      if ((count < this.#arity) || (count > most)) {
        throw FabrivalRuntimeError.functionArgumentCountRange(
          this.name, this.#arity, most, count);
      }
    } else if (count !== this.#arity) {
      throw FabrivalRuntimeError.functionArgumentCount(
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
   * Checks that a method argument is a function, for a method which calls
   * the function it is given (such as `forEach`).
   *
   * @param {string} method The method name, without the dot.
   * @param {number} index Which argument (1-based).
   * @param {BaseFabricValue} value The argument.
   * @returns {FabricFunction} The argument, as a function.
   * @throws {FabrivalRuntimeError} Thrown if it is not a function.
   */
  static mustBeFunctionArgument(method, index, value) {
    // A program's value, so checked: what it is is not known by construction.
    if (value instanceof FabricFunction) {
      return value;
    }

    const actualClass =
      (value instanceof FabricObject) ? value.className : null;

    throw FabrivalRuntimeError.methodArgumentClass(
      method, index, 'Function', value.typeName, actualClass);
  }

  static {
    this._prot_variadic('op ()');
    Object.freeze(this);
  }
}
