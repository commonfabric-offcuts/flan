import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricArray } from '#x/FabricArray';
import { FabricClass } from '#x/FabricClass';
import { FabricObject } from '#x/FabricObject';

/** @typedef {import('#x/FabricIota').FabricIota} FabricIota */

/**
 * @typedef {(...args: Array<BaseFabricValue>) => ?BaseFabricValue}
 * FunctionBody The JS function which a function calls: it takes the
 * arguments, as many as the function's arity, and returns the result, or
 * `null` if the call produces no value.
 */

/**
 * A function, per the manual's runtime chapter: an object that can be
 * called, which is to say a value of type `object` of the class which has the
 * method `op ()`. Besides the `iota` every object has, it has an arity, the
 * number of arguments a call must give. What a call does is a JS function,
 * the body.
 */
export class FabricFunction extends FabricObject {
  /** @type {number} How many arguments a call takes. */
  #arity;

  /** @type {FunctionBody} Function that a call runs. */
  #body;

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The function's `iota`.
   * @param {number} arity How many arguments a call takes, a non-negative
   *   integer.
   * @param {FunctionBody} body Function that a call runs.
   */
  constructor(iota, arity, body) {
    super(iota);

    if (!Number.isInteger(arity) || (arity < 0)) {
      throw FabrivalArgumentError.mustBe('arity', 'non-negative integer');
    } else if (typeof body !== 'function') {
      throw FabrivalArgumentError.mustBe('body', 'function');
    }

    this.#arity = arity;
    this.#body  = body;
  }

  //
  // Instance members
  //

  /** @returns {number} How many arguments a call takes. */
  get arity() {
    return this.#arity;
  }

  /**
   * Calls this function.
   *
   * @param {ReadonlyArray<BaseFabricValue>} args The arguments.
   * @returns {?BaseFabricValue} The result, or `null` if the call produces
   *   no value.
   * @throws {FabrivalRuntimeError} Thrown if the arguments are not as many as
   *   the function takes, or by the call itself.
   */
  call(args) {
    if (args.length !== this.#arity) {
      throw FabrivalRuntimeError.functionArgumentCount(
        this.name, this.#arity, args.length);
    }

    const result = this.#body(...args);

    return (result === null) ? null : BaseFabricValue.mustBeValue(result);
  }

  /**
   * Applies the model method `op ()`, which a call `f(...)` calls: calls
   * this function with the arguments. It takes any number of arguments
   * (see `BaseFabricValue._prot_variadic()`), since how many a call takes is
   * a matter of the function, which checks the count itself.
   *
   * @param {...BaseFabricValue} args The arguments.
   * @returns {?BaseFabricValue} The result, or `null` for no value.
   */
  ['_model_op ()'](...args) {
    return this.call(args);
  }

  /**
   * Applies the model method `apply`: calls this function with the elements
   * of an array as the arguments, in order, as a call `f(...)` with that
   * many arguments would. The array may not have a hole, since a hole is no
   * argument; the count is then the function's to check, as for any call.
   *
   * @param {BaseFabricValue} args The arguments, as an array.
   * @returns {?BaseFabricValue} The result, or `null` for no value.
   * @throws {FabrivalRuntimeError} Thrown if `args` is not an array or has a
   *   hole, or by the call (see {@link #call}).
   */
  _model_apply(args) {
    // A program's value, so checked: what it is is not known by construction.
    if (!(args instanceof FabricArray)) {
      throw FabrivalRuntimeError.methodArgumentType(
        'apply', 1, 'array', args.typeName);
    }

    // Walk the items: each element, and each run of holes as one item. An
    // array without holes has only elements, so the index is the element's.
    const values = [];
    const items  = args.items();

    while (items.next()) {
      if (items.holeCount !== 0) {
        throw FabrivalRuntimeError.methodArgumentHole(
          'apply', 1, values.length);
      }

      values.push(/** @type {BaseFabricValue} */ (items.element));
    }

    return this.call(values);
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'Function';

  /** @type {FabricClass} The class of these objects, `Function`. */
  static CLASS = FabricClass.define('Function', -8n);

  static {
    this._prot_variadic('op ()');
    Object.freeze(this);
  }
}
