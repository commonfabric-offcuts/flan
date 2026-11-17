import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricIota } from '#x/FabricIota';
import { FabricString } from '#x/FabricString';

/**
 * @typedef {(...args: Array<BaseFabricValue>) => BaseFabricValue}
 * FunctionBody The JS function which a `function` value calls: it takes the
 * arguments, as many as the function's arity, and returns the result.
 */

/**
 * A value of type `function`, per the manual's runtime chapter: something
 * that can be called, which is to say a value with the method `op ()`. It
 * has a name, an `iota` of its own, which is its identity (a function is
 * equal only to itself), and an arity, the number of arguments a call must
 * give. What a call does is a JS function, the body.
 */
export class FabricFunction extends BaseFabricValue {
  /** @type {string} The name. */
  #name;

  /** @type {FabricIota} The function's `iota`. */
  #iota;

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
    super();

    if (typeof name !== 'string') {
      throw FabrivalArgumentError.mustBe('name', 'string');
    } else if (!(iota instanceof FabricIota)) {
      throw FabrivalArgumentError.mustBe('iota', 'FabricIota');
    } else if (!Number.isInteger(arity) || (arity < 0)) {
      throw FabrivalArgumentError.mustBe('arity', 'non-negative integer');
    } else if (typeof body !== 'function') {
      throw FabrivalArgumentError.mustBe('body', 'function');
    }

    this.#name  = name;
    this.#iota  = iota;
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

  /** @returns {FabricIota} The function's `iota`. */
  get iota() {
    return this.#iota;
  }

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  /**
   * Calls this function.
   *
   * @param {ReadonlyArray<BaseFabricValue>} args The arguments.
   * @returns {BaseFabricValue} The result.
   * @throws {FabrivalRuntimeError} Thrown if the arguments are not as many as
   *   the function takes, or by the call itself.
   */
  call(args) {
    if (args.length !== this.#arity) {
      throw FabrivalRuntimeError.functionArgumentCount(
        this.#name, this.#arity, args.length);
    }

    return BaseFabricValue.mustBeValue(this.#body(...args));
  }

  /**
   * Compares this value with another `function` which is not this one: never
   * equal, since a function is equal only to itself.
   *
   * @override
   */
  _impl_equals(other_unused) {
    return false;
  }

  /**
   * Applies the model method `op ()`, which a call `f(...)` calls: calls
   * this function with the arguments. This is the one model method that takes
   * any number of arguments, since how many a call takes is a matter of the
   * function, which checks the count itself.
   *
   * @param {...BaseFabricValue} args The arguments.
   * @returns {BaseFabricValue} The result.
   */
  ['_model_op ()'](...args) {
    return this.call(args);
  }

  /** @returns {FabricIota} The model method `get iota`: the function's. */
  ['_model_get iota']() {
    return this.#iota;
  }

  /** @returns {FabricString} The model method `get name`: the name. */
  ['_model_get name']() {
    return new FabricString(this.#name);
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'function';

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
