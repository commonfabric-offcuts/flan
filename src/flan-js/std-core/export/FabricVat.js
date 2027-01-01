import {
  FabricArray, FabricBoolean, FabricClass, FabricObject
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';

import { FabricLoader } from '#x/FabricLoader';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/data-model').FabricPickle} FabricPickle */
/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/** @typedef {import('@this/error').FlanError} FlanError */
/** @typedef {import('#x/FabricLoader').LoaderVat} LoaderVat */

/**
 * @typedef {{
 *   init: (
 *     args: ReadonlyArray<BaseFabricValue>,
 *     keywords: ?ReadonlyMap<string, BaseFabricValue>,
 *     callerIotas?: IotaFactory
 *   ) => ?BaseFabricValue,
 *   children: () => ReadonlyArray<VatHandle>,
 *   reap: (child: VatHandle) => void,
 *   ended: boolean,
 *   exportsOf: LoaderVat['exportsOf'],
 *   loader: LoaderVat['loader'],
 *   endReasonElseNull: () => ?FabricPickle,
 *   end: () => Array<FlanError>,
 *   passOn: (failures: ReadonlyArray<FlanError>) => void,
 *   supervise: (supervisor: FabricObject, vat: FabricVat) => void,
 *   whenEnded: (listener: () => void) => void
 * }} VatHandle
 * The host side of a vat made by a `vats` object (see `FabricVats`). `init`
 * is what `vat.init(...)` does, once, which is to run the vat's
 * initialization with the arguments, which cross into the vat,
 * and give back the vat's face, which crosses out of it, or `null` for
 * `void`; it throws what the initialization raises, as an error of the
 * calling vat, whose `iota`s `callerIotas` makes (by default, the making
 * vat's). `children()` gives the vats this vat made, in the order made,
 * ended ones included, until `reap()` drops one. `ended` is whether the vat has
 * ended; `endReasonElseNull()` gives the problem which ended it, a pickle, or
 * `null` while it has not; `loader()` and `exportsOf()` are as for a
 * `LoaderVat`; `end()` ends it, if it has not ended, releasing what it holds,
 * and gives the failures to close the files which it had open, or which a vat
 * beneath it had, in the order they were closed; `passOn()` gives such
 * failures, which no call is to raise, to whatever is to report them;
 * `supervise()` gives it its supervisor, with the `Vat` which stands for it
 * where that is told of it; and `whenEnded()` registers a function to call once
 * it ends (at once, if it has).
 */

/**
 * A vat, as a value of the vat which made it (see the manual's page on
 * `vats`): a handle on another vat, made by `vats.make(...)`, which runs
 * none of the vat's program. `vat.init(...)` runs its initialization,
 * once, its arguments crossing into the vat, and gives the vat's face, which
 * crosses out of it (an object as a forwarder, which the outside then
 * calls). What the vat holds (its program, its state, its capabilities) is
 * reachable only through such calls. Besides,
 * the vat's controller (the program holding this handle) can ask whether
 * the vat has ended (`.ended`) and why (`.endReason`), end it (`.end()`),
 * reach the vats it made (`.children`), each a `Vat` of the controller's
 * own, as callable and controllable as this one, drop an ended one from them
 * (`.reap()`), and add code to it (`.loader`).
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
   * @type {?FabricLoader} What adds code to the vat, made when first asked for,
   * so that `.loader` gives the same object each time; `null` before then.
   */
  #loader = null;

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

    if (typeof handle?.init !== 'function') {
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
   * @returns {FabricLoader} The model method `get loader`: what adds code to
   * the vat (the same object each time).
   */
  ['_model_get loader']() {
    this.#loader ??= new FabricLoader(
      this.#iotaFactory.makeIota(), this.#iotaFactory, this.#handle);

    return this.#loader;
  }

  /**
   * Applies the model method `end`: ends the vat, if it has not ended,
   * releasing what it holds; a call of it after this raises `VatEnded`.
   *
   * @returns {null} `void`.
   * @throws {FlanError} Thrown if a file which the vat had open, or a vat
   *   beneath it, can't be closed. By then, everything which was to be closed
   *   has been, and every vat has ended. It is the first such failure. The
   *   others are passed on.
   */
  _model_end() {
    const [failure, ...rest] = this.#handle.end();

    if (failure !== undefined) {
      this.#handle.passOn(rest);
      throw failure;
    }

    return null;
  }

  /**
   * Applies the model method `reap`: drops one of the vats this vat made,
   * which has ended, from its `children`, and with it everything beneath it.
   * The `Vat` given still works, as that of an ended vat.
   *
   * @param {BaseFabricValue} child The child, a `Vat`.
   * @returns {null} `void`.
   * @throws {FlanRuntimeError} Thrown if the argument is not a `Vat`
   *   (`ArgWrongClass`), is not one of this vat's children (`NotAChildVat`;
   *   one already reaped is not), or has not ended (`VatNotEnded`).
   */
  _model_reap(child) {
    if (!(child instanceof FabricVat)) {
      throw FlanRuntimeError.methodArgClass(
        'reap', 1, 'Vat', child.className);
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
   * Applies the model method `init`: runs the vat's initialization, once, with
   * the arguments given, and gives the vat's face. It takes any number of
   * arguments (see `BaseFabricValue._prot_variadic()`) and any keyword
   * arguments (see `BaseFabricValue._prot_keywordArgs()`), since which it takes
   * depends on the vat's program.
   *
   * @param {ReadonlyArray<BaseFabricValue>} args The positional arguments.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` (the default) for none.
   * @returns {?BaseFabricValue} The face, or `null` for `void`.
   */
  _model_init(args, keywords = null) {
    return this.#handle.init(args, keywords, this.#iotaFactory);
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'Vat';

  /** @type {FabricClass} The class of these objects, `Vat`. */
  static CLASS = FabricClass.define('Vat');

  static {
    this._prot_variadic('init');
    this._prot_keywordArgs('init', null);
    Object.freeze(this);
  }
}
