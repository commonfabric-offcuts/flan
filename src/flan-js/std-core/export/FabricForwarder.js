import { FabricClass, FabricObject } from '@this/data-model';
import { FlanArgError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').Caller} Caller */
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
 * of that vat's own (named as the object it stands for is), and of the
 * class `Forwarder`. It has methods of its own for those every object has (its
 * `iota`, its class, equality, and the rest), but for the defaults which a
 * class a program defines may override (`op as`, and for a class,
 * `op as from`); every other method call, a call of it included, is a
 * **cross-vat call**: the method of the object it stands for, called in that
 * object's vat (see {@link #forward}). Its own members for `op as`,
 * `op as from`, and `op instanceof from` make that call, so that the coercion
 * and instance-test operators send those methods to it as they do to any value,
 * and so does its {@link #callerElseNull}, for `op ()`, so that a built-in
 * method calls one it is given (as `map` calls its function) as it calls any
 * value. Those members are defaults (see `BaseFabricValue.isDefaultMethod()`),
 * whose place the object's own method takes in a call by name, so that it is
 * what checks the arguments.
 *
 * The object it stands for is held not here but by crossing (`VatSides`, in
 * `@this/flan-exec`), which lets go of it once that object's vat has ended,
 * so that a forwarder for an object of an ended vat holds nothing of it.
 */
export class FabricForwarder extends FabricObject {
  /**
   * @type {*} The vat which the object this stands for is of, as the code for
   * crossing between vats holds it; opaque here.
   */
  #originSide;

  /** @type {ForwardFunction} What makes a cross-vat call. */
  #forward;

  /**
   * @type {?string} The source name of the stream this stands for, or `null`
   * if it is not an input stream.
   */
  #sourceName;

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The forwarder's `iota`, of the vat holding it.
   * @param {*} originSide The vat which the object it stands for is of, as the
   *   code for crossing between vats holds it.
   * @param {ForwardFunction} forward What makes a cross-vat call.
   * @param {?string} [sourceName] The source name of the input stream it stands
   *   for (see {@link FabricInputStream#sourceName}), or `null` if it stands
   *   for something else.
   */
  constructor(iota, originSide, forward, sourceName = null) {
    super(iota);

    if (typeof forward !== 'function') {
      throw FlanArgError.mustBe('forward', 'function');
    }

    this.#originSide = originSide;
    this.#forward    = forward;
    this.#sourceName = sourceName;
  }

  //
  // Instance members
  //

  /** @override */
  get isClassOrForwarder() {
    return true;
  }

  /** @returns {*} The vat the object this stands for is of. */
  get originSide() {
    return this.#originSide;
  }

  /**
   * @returns {?string} What the locations of text read through this name its
   * source by: as the stream itself names it, if this stands for an input
   * stream, and otherwise by this one's name, or `null` for nothing.
   */
  get sourceName() {
    return this.#sourceName ?? this.name;
  }

  /**
   * Gets what calls this forwarder, as a call of it does: a cross-vat call
   * of the method `op ()` of the object it stands for (see {@link #forward}),
   * which throws there if that object has no such method.
   *
   * @override
   * @returns {Caller} What calls it.
   */
  callerElseNull() {
    return (args) => this.#forward('op ()', args, FabricForwarder.#NO_KEYWORDS);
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

  /**
   * The model method `op as`, by a cross-vat call (see the class comment).
   *
   * @param {BaseFabricValue} cls The class to convert to.
   * @returns {?BaseFabricValue} The result, or `null` for `void`.
   */
  ['_model_op as'](cls) {
    return this.#forward('op as', [cls], FabricForwarder.#NO_KEYWORDS);
  }

  /**
   * The model method `op as from`, by a cross-vat call (see the class
   * comment).
   *
   * @param {BaseFabricValue} value The value to convert.
   * @returns {?BaseFabricValue} The result, or `null` for `void`.
   */
  ['_model_op as from'](value) {
    return this.#forward('op as from', [value], FabricForwarder.#NO_KEYWORDS);
  }

  /**
   * The model method `op instanceof from`, by a cross-vat call (see the
   * class comment).
   *
   * @param {BaseFabricValue} value The value to test.
   * @returns {?BaseFabricValue} The result.
   */
  ['_model_op instanceof from'](value) {
    return this.#forward('op instanceof from', [value],
      FabricForwarder.#NO_KEYWORDS);
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'Forwarder';

  /** @type {ReadonlyMap<string, BaseFabricValue>} No keyword arguments. */
  static #NO_KEYWORDS = new Map();

  /** @type {FabricClass} The class of these objects, `Forwarder`. */
  static CLASS = FabricClass.define('Forwarder');

  static {
    this._prot_defaultMethod('op as');
    this._prot_defaultMethod('op as from');
    this._prot_defaultMethod('op instanceof from');
    Object.freeze(this);
  }
}
