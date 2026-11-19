import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricObject } from '#x/FabricObject';
import { FabricString } from '#x/FabricString';

/** @typedef {import('#x/FabricIota').FabricIota} FabricIota */

/**
 * @typedef {(...args: Array<BaseFabricValue>) => ?BaseFabricValue}
 * FunctionBody The JS function which a function calls: it takes the
 * arguments, as many as the function's arity, and returns the result, or
 * `null` if the call produces no value.
 */

/**
 * A function, per the manual's runtime chapter: an object that can be
 * called, which is to say a value of type `object` of the kind which has the
 * method `op ()`. Besides the name and the `iota` every object has, it has an
 * arity, the number of arguments a call must give, and the getter `name`.
 * What a call does is a JS function, the body.
 */
export class FabricFunction extends FabricObject {
  /** @type {number} How many arguments a call takes. */
  #arity;

  /** @type {FunctionBody} Function that a call runs. */
  #body;

  /**
   * Constructs an instance.
   *
   * @param {string} name The name.
   * @param {FabricIota} iota The function's `iota`.
   * @param {number} arity How many arguments a call takes, a non-negative
   *   integer.
   * @param {FunctionBody} body Function that a call runs.
   */
  constructor(name, iota, arity, body) {
    super(name, iota);

    if (!Number.isInteger(arity) || (arity < 0)) {
      throw FabrivalArgumentError.mustBe('arity', 'non-negative integer');
    } else if (typeof body !== 'function') {
      throw FabrivalArgumentError.mustBe('body', 'function');
    }

    this.#arity = arity;
    this.#body  = body;
  }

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
   * this function with the arguments. This is the one model method that takes
   * any number of arguments, since how many a call takes is a matter of the
   * function, which checks the count itself.
   *
   * @param {...BaseFabricValue} args The arguments.
   * @returns {?BaseFabricValue} The result, or `null` for no value.
   */
  ['_model_op ()'](...args) {
    return this.call(args);
  }

  /** @returns {FabricString} The model method `get name`: the name. */
  ['_model_get name']() {
    return new FabricString(this.name);
  }

  static {
    Object.freeze(this);
  }
}
