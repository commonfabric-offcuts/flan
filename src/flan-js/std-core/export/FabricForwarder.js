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
 * class `Forwarder`. It answers the methods every object
 * has itself (its `iota`, its class, equality, and the rest), but for the
 * defaults which a class a program defines may override (`op as`, and for
 * a class, `op as from`); every other method call, a call of it included,
 * is a **cross-vat call**: the method of the object it stands for, called
 * in that object's vat (see {@link #forward}). Its own members for `op as`,
 * `op as from`, and `op instanceof from` make that call, so that the
 * coercion and instance-test operators send those methods to it as they do
 * to any value, and so does its {@link #callerElseNull}, for `op ()`, so
 * that a built-in method calls one it is given (as `map` calls its
 * function) as it calls any value.
 *
 * The object it stands for is held not here but by crossing (`VatSides`, in
 * `@this/flan-exec`), which lets go of it once that object's vat has ended,
 * so that a forwarder for an object of an ended vat holds nothing of it.
 */
export class FabricForwarder extends FabricObject {
  /**
   * @type {*} The vat the object this stands for is of, as the vats' side
   * of crossing knows it; opaque here.
   */
  #originSide;

  /** @type {ForwardFunction} What makes a cross-vat call. */
  #forward;

  /**
   * @type {?string} The source name of the stream this stands for, or `null`
   * if it is no input stream.
   */
  #sourceName;

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The forwarder's `iota`, of the vat holding it.
   * @param {*} originSide The vat the object it stands for is of, as
   *   crossing knows it.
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
   * which that object answers or not in its own vat.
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
   * The model method `op as`, by a cross-vat call (see the class comment). As
   * for any other such call, the object's own method checks the arguments, so
   * this takes any (see `BaseFabricValue._prot_variadic()` and
   * `BaseFabricValue._prot_keywordArgs()`).
   *
   * @param {...*} args The positional arguments (the class to convert to), then
   *   the keyword arguments if the call gives any.
   * @returns {?BaseFabricValue} The answer, or `null` for `void`.
   */
  ['_model_op as'](...args) {
    return this.#forwardAll('op as', args);
  }

  /**
   * The model method `op as from`, by a cross-vat call, which takes any
   * arguments, as `op as` does.
   *
   * @param {...*} args The positional arguments (the value to convert), then
   *   the keyword arguments if the call gives any.
   * @returns {?BaseFabricValue} The answer, or `null` for `void`.
   */
  ['_model_op as from'](...args) {
    return this.#forwardAll('op as from', args);
  }

  /**
   * The model method `op instanceof from`, by a cross-vat call, which takes any
   * arguments, as `op as` does.
   *
   * @param {...*} args The positional arguments (the value to test), then the
   *   keyword arguments if the call gives any.
   * @returns {?BaseFabricValue} The answer.
   */
  ['_model_op instanceof from'](...args) {
    return this.#forwardAll('op instanceof from', args);
  }

  /**
   * Makes a cross-vat call from what a variadic member is given.
   *
   * @param {string} name The method's name.
   * @param {Array<*>} args The positional arguments, then the keyword arguments
   *   if the call gives any.
   * @returns {?BaseFabricValue} The result, or `null` for `void`.
   */
  #forwardAll(name, args) {
    // The keyword arguments are a `Map`, which no positional argument (a value)
    // is.
    const keywords = (args.at(-1) instanceof Map)
      ? args.pop()
      : FabricForwarder.#NO_KEYWORDS;

    return this.#forward(name, args, keywords);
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
    for (const name of ['op as', 'op as from', 'op instanceof from']) {
      this._prot_variadic(name);
      this._prot_keywordArgs(name, null);
    }

    Object.freeze(this);
  }
}
