import {
  FabricArray, FabricBoolean, FabricClass, FabricObject
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/data-model').FabricPickle} FabricPickle */
/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */

/**
 * @typedef {{
 *   call: (
 *     args: ReadonlyArray<BaseFabricValue>,
 *     keywords: ?ReadonlyMap<string, BaseFabricValue>,
 *     callerIotas?: IotaFactory
 *   ) => ?BaseFabricValue,
 *   init: (
 *     args: ReadonlyArray<BaseFabricValue>,
 *     keywords: ?ReadonlyMap<string, BaseFabricValue>,
 *     callerIotas?: IotaFactory
 *   ) => void,
 *   children: () => ReadonlyArray<VatHandle>,
 *   reap: (child: VatHandle) => void,
 *   ended: boolean,
 *   endReasonElseNull: () => ?FabricPickle,
 *   end: () => void,
 *   whenEnded: (listener: () => void) => void
 * }} VatHandle
 * The host side of a vat made by a `vats` object (see `FabricVats`). `init`
 * is what `vat.init(...)` does, once, which is to run the vat's
 * initialization with the arguments, data only, giving the vat its run
 * function. `call` is what `vat.run(...)` does, which is to call the run
 * function with the arguments, data only, and give back its result, data
 * only, or `null` for `void`; it throws what the call raises, as an error of
 * the calling vat, whose `iota`s `callerIotas` makes (by default, the making
 * vat's). `children()` gives the vats this vat made, in the order made,
 * ended ones included, until `reap()` drops one. `ended` says whether the
 * vat has ended;
 * `endReasonElseNull()` gives the problem which ended it, a pickle, or
 * `null` while it has not; `end()` ends it, if it has not ended, releasing
 * what it holds; and `whenEnded()` registers a function to call once it
 * ends (at once, if it has).
 */

/**
 * A vat, as a value of the vat which made it (see the manual's page on
 * `vats`): a handle on another vat, made by `vats.make(...)`, which runs
 * none of the vat's program. `vat.init(...)` runs its initialization, once;
 * then `vat.run(...)` calls its run function, the arguments and the result
 * crossing between the vats, as
 * often as wanted. What the vat holds (its program, its state, its
 * capabilities) is reachable only through such calls. Besides,
 * the vat's controller (the program holding this handle) can ask whether
 * the vat has ended (`.ended`) and why (`.endReason`), end it (`.end()`),
 * reach the vats it made (`.children`), each a `Vat` of the controller's
 * own, as callable and controllable as this one, and drop an ended one from
 * them (`.reap()`).
 */
export class FabricVat extends FabricObject {
  /** @type {VatHandle} The host side of the vat. */
  #handle;

  /**
   * @type {IotaFactory} The maker of the `iota`s of the vat holding this
   * object: its calls' errors, and the `Vat`s of the vat's children, are its
   * objects.
   */
  #iotaFactory;

  /**
   * @type {Map<VatHandle, FabricVat>} The `Vat`s of the vat's children, as
   * objects of the vat holding this one, made when first asked for: one per
   * child, so that `.children` gives the same object for a child each time.
   */
  #children = new Map();

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The object's `iota`, from the vat holding it.
   * @param {VatHandle} handle The host side of the vat.
   * @param {IotaFactory} iotaFactory The maker of the `iota`s of the vat
   *   holding this object.
   */
  constructor(iota, handle, iotaFactory) {
    super(iota);

    if (typeof handle?.call !== 'function') {
      throw FlanArgError.mustBe('handle', 'VatHandle');
    } else if (typeof iotaFactory?.makeIota !== 'function') {
      throw FlanArgError.mustBe('iotaFactory', 'IotaFactory');
    }

    this.#handle      = handle;
    this.#iotaFactory = iotaFactory;
  }

  //
  // Instance members
  //

  /**
   * @returns {FabricArray} The model method `get children`: the vats this
   * vat made, in the order made, ended ones included, each a `Vat` of the
   * vat holding this one (the same object for a child each time).
   */
  ['_model_get children']() {
    const vats = [];

    for (const handle of this.#handle.children()) {
      let vat = this.#children.get(handle);

      if (vat === undefined) {
        const iotas = this.#iotaFactory;

        vat = new FabricVat(iotas.makeIota(), handle, iotas);
        this.#children.set(handle, vat);
      }

      vats.push(vat);
    }

    return new FabricArray(vats);
  }

  /**
   * @returns {FabricBoolean} The model method `get ended`: whether the vat
   * has ended.
   */
  ['_model_get ended']() {
    return this.#handle.ended ? FabricBoolean.TRUE : FabricBoolean.FALSE;
  }

  /**
   * @returns {?FabricPickle} The model method `get endReason`: the problem
   * which ended the vat, or `null` (`void`) while it has not ended.
   */
  ['_model_get endReason']() {
    return this.#handle.endReasonElseNull();
  }

  /**
   * Applies the model method `end`: ends the vat, if it has not ended,
   * releasing what it holds; a call of it after this raises `VatEnded`.
   *
   * @returns {null} `void`.
   */
  _model_end() {
    this.#handle.end();
    return null;
  }

  /**
   * Applies the model method `reap`: drops one of the vats this vat made,
   * which has ended, from its `children`, and with it everything beneath it.
   * The `Vat` given still answers as an ended vat.
   *
   * @param {BaseFabricValue} child The child, a `Vat`.
   * @returns {null} `void`.
   * @throws {FlanRuntimeError} Thrown if the argument is not a `Vat`
   *   (`ArgWrongClass`), is not one of this vat's children (`NotAChildVat`;
   *   one already reaped is not), or has not ended (`VatNotEnded`).
   */
  _model_reap(child) {
    if (!(child instanceof FabricVat)) {
      const actualClass =
        (child instanceof FabricObject) ? child.className : null;

      throw FlanRuntimeError.methodArgClass(
        'reap', 1, 'Vat', child.typeName, actualClass);
    }

    const handle = child.#handle;

    if (!this.#handle.children().includes(handle)) {
      throw FlanRuntimeError.ofProblem('NotAChildVat', {});
    } else if (!handle.ended) {
      throw FlanRuntimeError.ofProblem('VatNotEnded', {});
    }

    this.#handle.reap(handle);
    this.#children.delete(handle);

    return null;
  }

  /**
   * Applies the model method `init`, `vat.init(...)`: runs the vat's
   * initialization with the arguments, once, before any run. It takes any
   * number of arguments and any keyword arguments, which the vat's init
   * function checks.
   *
   * @param {...*} args The positional arguments, then the keyword arguments
   *   if the call gives any (a `Map`).
   * @returns {null} `void`.
   */
  ['_model_init'](...args) {
    const keywords = (args.at(-1) instanceof Map) ? args.pop() : null;

    this.#handle.init(args, keywords, this.#iotaFactory);
    return null;
  }

  /**
   * Applies the model method `run`, `vat.run(...)`: calls the vat's run
   * function with the arguments. It takes any number of
   * arguments (see `BaseFabricValue._prot_variadic()`) and any keyword
   * arguments (see `BaseFabricValue._prot_keywordArgs()`), which the main
   * function checks.
   *
   * @param {...*} args The positional arguments, then the keyword arguments
   *   if the call gives any (a `Map`).
   * @returns {?BaseFabricValue} The result, or `null` for `void`.
   */
  ['_model_run'](...args) {
    // The keyword arguments, if any, are last, and are a `Map`, which no
    // positional argument (a value) is.
    const keywords = (args.at(-1) instanceof Map) ? args.pop() : null;

    return this.#handle.call(args, keywords, this.#iotaFactory);
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'Vat';

  /** @type {FabricClass} The class of these objects, `Vat`. */
  static CLASS = FabricClass.define('Vat', -67n);

  static {
    this._prot_variadic('init');
    this._prot_keywordArgs('init', null);
    this._prot_variadic('run');
    this._prot_keywordArgs('run', null);
    Object.freeze(this);
  }
}
