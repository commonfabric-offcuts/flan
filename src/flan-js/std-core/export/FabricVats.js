import {
  BaseFabricValue, FabricClass, FabricObject, FabricRecord
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';

import { FabricVat } from '#x/FabricVat';

/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/** @typedef {import('#x/FabricVat').VatHandle} VatHandle */

/**
 * @typedef {{
 *   make: (
 *     program: BaseFabricValue,
 *     cap: ?FabricRecord,
 *     iotaFactory: IotaFactory
 *   ) => VatHandle
 * }} VatFacility
 * The host's facility for making vats, which a `vats` object makes them
 * with: given the program (a `Program` AST, as a value), the record of what
 * the new vat's `cap:` is granted (or `null` for nothing), and the factory
 * of the making vat's identities (for the errors it raises there), it makes
 * the vat and gives its host side. It throws, as errors of the making vat,
 * what making it raises.
 */

/**
 * The capability to make vats (see the manual's page on `vats`): the
 * object a vat's `cap:` binds as `vats`, if its host grants it. A vat makes
 * its own, as it does its `fileSystem`, since the vats it makes are objects
 * of its own (their `iota`s are from its sequence), around its host's
 * facility for making vats.
 */
export class FabricVats extends FabricObject {
  /** @type {IotaFactory} The maker of the vat's `iota`s. */
  #iotaFactory;

  /** @type {VatFacility} The host's facility for making vats. */
  #maker;

  /**
   * @type {Array<VatHandle>} The vats made here, in the order made, ended
   * ones included: the vat's children, which its controller sees (see
   * {@link #madeHandles}) and which {@link #endAll} ends. They are kept
   * until the controller reaps them (see {@link #drop}), as a POSIX
   * process's children are listed until reaped; an ended one holds only
   * what reporting it takes.
   */
  #made = [];

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The object's `iota`.
   * @param {IotaFactory} iotaFactory The maker of the vat's `iota`s, which
   *   the vats it makes get theirs from.
   * @param {VatFacility} maker The host's facility for making vats.
   */
  constructor(iota, iotaFactory, maker) {
    super(iota);

    if (typeof maker?.make !== 'function') {
      throw FlanArgError.mustBe('maker', 'VatFacility');
    }

    this.#iotaFactory = iotaFactory;
    this.#maker       = maker;
  }

  //
  // Instance members
  //

  /**
   * @returns {VatFacility} The host's facility for making vats, which a vat
   * made with this one's grant of `vats` gets its own `vats` around.
   */
  get maker() {
    return this.#maker;
  }

  /**
   * @returns {ReadonlyArray<VatHandle>} The vats made here, in the order
   * made, ended ones included.
   */
  get madeHandles() {
    return Object.freeze([...this.#made]);
  }

  /**
   * Drops a vat made here from the list of them, as its controller's
   * reaping does. Nothing else drops one.
   *
   * @param {VatHandle} handle The vat's host side.
   */
  drop(handle) {
    const made  = this.#made;
    const index = made.indexOf(handle);

    if (index !== -1) {
      made.splice(index, 1);
    }
  }

  /**
   * Ends every vat made here which has not ended, as the host does when the
   * vat this belongs to ends: the vats a vat controls end with it. They stay
   * listed (see {@link #madeHandles}), ended.
   */
  endAll() {
    for (const handle of [...this.#made]) {
      handle.end();
    }
  }

  /**
   * Applies the model method `make`: makes a vat, running the given
   * program's top level in it once, which gives the vat's main function.
   *
   * @param {BaseFabricValue} program The program, a `Program` AST.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments (see `_prot_keywordArgs()`): `cap`, a record of what the
   *   vat's `cap:` is granted; or `null` for none.
   * @returns {FabricVat} The vat.
   * @throws {FlanRuntimeError} Thrown if `cap` is not a record, or by the
   *   making of the vat.
   */
  _model_make(program, keywords = null) {
    BaseFabricValue.mustBeValue(program);

    const cap = keywords?.get(FabricVats.#KEY_CAP) ?? null;

    if ((cap !== null) && !(cap instanceof FabricRecord)) {
      throw FlanRuntimeError.optionType(
        FabricVats.#KEY_CAP, ['record'], cap.typeName, 'keyword');
    }

    const iotas  = this.#iotaFactory;
    const handle = this.#maker.make(program, cap, iotas);

    this.#made.push(handle);

    return new FabricVat(iotas.makeIota(), handle, iotas);
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'Vats';

  /** @type {FabricClass} The class of these objects, `Vats`. */
  static CLASS = FabricClass.define('Vats', -68n);

  /** @type {string} The name the object is bound under in `cap:`. */
  static NAME = 'vats';

  /** @type {string} The key of the keyword `cap`. */
  static #KEY_CAP = 'cap';

  static {
    this._prot_keywordArgs('make', ['cap']);
    Object.freeze(this);
  }
}
