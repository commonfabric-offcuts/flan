import { FabricBoolean, FabricClass, FabricObject } from '@this/data-model';
import { FlanArgError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/data-model').FabricPickle} FabricPickle */

/**
 * @typedef {{
 *   call: (
 *     args: ReadonlyArray<BaseFabricValue>,
 *     keywords: ?ReadonlyMap<string, BaseFabricValue>
 *   ) => ?BaseFabricValue,
 *   ended: boolean,
 *   endReasonElseNull: () => ?FabricPickle,
 *   end: () => void,
 *   whenEnded: (listener: () => void) => void
 * }} VatHandle
 * The host side of a vat made by a `vats` object (see `FabricVats`). `call`
 * is what a call of the vat does, which is to call the vat's main function
 * with the arguments, data only, and give back its result, data only, or
 * `null` for `void`; it throws what the call raises, as an error of the
 * calling vat. `ended` says whether the vat has ended;
 * `endReasonElseNull()` gives the problem which ended it, a pickle, or
 * `null` while it has not; `end()` ends it, if it has not ended, releasing
 * what it holds; and `whenEnded()` registers a function to call once it
 * ends (at once, if it has).
 */

/**
 * A vat, as a value of the vat which made it (see the manual's page on
 * `vats`): a handle on another vat, made by `vats.make(...)`. Its main
 * method is `op ()`: a call of the vat, `vat(...)`, calls its main
 * function, data in and data out. What the vat holds (its program, its
 * state, its capabilities) is reachable only through such calls. Besides,
 * the vat's controller (the program holding this handle) can ask whether
 * the vat has ended (`.ended`) and why (`.endReason`), and end it
 * (`.end()`).
 */
export class FabricVat extends FabricObject {
  /** @type {VatHandle} The host side of the vat. */
  #handle;

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The object's `iota`, from the making vat.
   * @param {VatHandle} handle The host side of the vat.
   */
  constructor(iota, handle) {
    super(iota);

    if (typeof handle?.call !== 'function') {
      throw FlanArgError.mustBe('handle', 'VatHandle');
    }

    this.#handle = handle;
  }

  //
  // Instance members
  //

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
   * Applies the model method `op ()`, which a call `vat(...)` calls: calls
   * the vat's main function with the arguments. It takes any number of
   * arguments (see `BaseFabricValue._prot_variadic()`) and any keyword
   * arguments (see `BaseFabricValue._prot_keywordArgs()`), which the main
   * function checks.
   *
   * @param {...*} args The positional arguments, then the keyword arguments
   *   if the call gives any (a `Map`).
   * @returns {?BaseFabricValue} The result, or `null` for `void`.
   */
  ['_model_op ()'](...args) {
    // The keyword arguments, if any, are last, and are a `Map`, which no
    // positional argument (a value) is.
    const keywords = (args.at(-1) instanceof Map) ? args.pop() : null;

    return this.#handle.call(args, keywords);
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'Vat';

  /** @type {FabricClass} The class of these objects, `Vat`. */
  static CLASS = FabricClass.define('Vat', -67n);

  static {
    this._prot_variadic('op ()');
    this._prot_keywordArgs('op ()', null);
    Object.freeze(this);
  }
}
