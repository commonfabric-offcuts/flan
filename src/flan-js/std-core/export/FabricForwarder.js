import { FabricClass, FabricObject } from '@this/data-model';
import { FlanArgError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */

/**
 * @typedef {(name: string, args: ReadonlyArray<BaseFabricValue>,
 *   keywords: ReadonlyMap<string, BaseFabricValue>) => ?BaseFabricValue}
 *   ForwardFunction
 * What a forwarder calls to make a cross-vat call of a method of the object
 * it stands for: given the method's name and the arguments, it calls the
 * method in the object's vat, the arguments and the result crossing as
 * values cross between vats, and gives the result (`null` for `void`).
 */

/**
 * A forwarder, per the manual's page on `vats`: the object which stands, in
 * one vat, for an object of another, which a value crossing between vats
 * holds in its place. It is an object of the vat holding it, with an `iota`
 * of that vat's own (a system-made one, named as the object it stands for
 * is), and of the class `Forwarder`. It answers the methods every object
 * has itself (its `iota`, its class, equality, and the rest); every other
 * method call, a call of it included, is a **cross-vat call**: the method
 * of the object it stands for, called in that object's vat (see
 * {@link #forward}).
 */
export class FabricForwarder extends FabricObject {
  /** @type {BaseFabricValue} The object this stands for, in its own vat. */
  #origin;

  /**
   * @type {*} The vat the object this stands for is of, as the vats' side
   * of crossing knows it; opaque here.
   */
  #originSide;

  /** @type {ForwardFunction} What makes a cross-vat call. */
  #forward;

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The forwarder's `iota`, of the vat holding it.
   * @param {BaseFabricValue} origin The object it stands for.
   * @param {*} originSide The vat that object is of, as crossing knows it.
   * @param {ForwardFunction} forward What makes a cross-vat call.
   */
  constructor(iota, origin, originSide, forward) {
    super(iota);

    if (typeof forward !== 'function') {
      throw FlanArgError.mustBe('forward', 'function');
    }

    this.#origin     = origin;
    this.#originSide = originSide;
    this.#forward    = forward;
  }

  //
  // Instance members
  //

  /** @returns {BaseFabricValue} The object this stands for. */
  get origin() {
    return this.#origin;
  }

  /** @returns {*} The vat the object this stands for is of. */
  get originSide() {
    return this.#originSide;
  }

  /**
   * Makes a cross-vat call: calls a method of the object this stands for,
   * in that object's vat.
   *
   * @param {string} name The method's name.
   * @param {ReadonlyArray<BaseFabricValue>} args The positional arguments.
   * @param {ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments.
   * @returns {?BaseFabricValue} The result, or `null` for `void`.
   */
  forward(name, args, keywords) {
    return this.#forward(name, args, keywords);
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'Forwarder';

  /** @type {FabricClass} The class of these objects, `Forwarder`. */
  static CLASS = FabricClass.define('Forwarder', -72n);

  static {
    Object.freeze(this);
  }
}
