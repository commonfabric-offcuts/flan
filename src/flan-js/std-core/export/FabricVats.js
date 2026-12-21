import {
  BaseFabricValue, FabricArray, FabricClass, FabricObject, FabricString,
  FabricSymbol
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { MessageText } from '@this/text-syntax';

import { FabricVat } from '#x/FabricVat';

/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/** @typedef {import('#x/FabricVat').VatHandle} VatHandle */

/**
 * @typedef {{
 *   make: (
 *     program: BaseFabricValue,
 *     iotaFactory: IotaFactory,
 *     forHost?: boolean,
 *     grantNames?: ?ReadonlyArray<string>
 *   ) => VatHandle
 * }} VatFacility
 * The host's facility for making vats, which a `vats` object makes them
 * with: given the program (a `Program` AST, as a value), the factory of the
 * making vat's identities (for the errors it raises there), whether a host
 * makes it (never, here), and the names the grant will have to check the
 * program's free names against (or `null`), it makes the vat, granted
 * nothing yet, and gives its host side. It throws, as errors of the making
 * vat, what making it raises.
 */

/**
 * The capability to make vats (see the manual's page on `vats`): the
 * object a vat's grant holds as `vats`, if its host grants it. A vat makes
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
   * Applies the model method `make`: makes a vat of the given program,
   * running none of it. Its initialization, which grants it what it gets,
   * is the made vat's `init`. With the keyword argument `grantNames`, an
   * array of the names (each a `symbol` or a `string`) the grant will have,
   * a free name of the program not among them is an unbound variable now,
   * located in the program, as one in a program declaring `main` is.
   *
   * @param {BaseFabricValue} program The program, a `Program` AST.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` (the default) for none.
   * @returns {FabricVat} The vat.
   * @throws {Error} Thrown (as a `FlanRuntimeError`) by the making of the
   *   vat, or if `grantNames` is not as it must be.
   */
  _model_make(program, keywords = null) {
    BaseFabricValue.mustBeValue(program);

    const iotas  = this.#iotaFactory;
    const handle = this.#maker.make(program, iotas, false,
      FabricVats.#grantNamesOf(keywords));

    this.#made.push(handle);

    return new FabricVat(iotas.makeIota(), handle, iotas);
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'Vats';

  /** @type {FabricClass} The class of these objects, `Vats`. */
  static CLASS = FabricClass.define('Vats');

  /** @type {string} The name the object is conventionally granted under. */
  static NAME = 'vats';

  /** @type {string} The keyword of `make`'s grant names. */
  static #GRANT_NAMES = 'grantNames';

  /**
   * Gets the names `make`'s keyword argument `grantNames` gives.
   *
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @returns {?Array<string>} The names, or `null` without the keyword.
   * @throws {FlanRuntimeError} Thrown if it is not an array of names.
   */
  static #grantNamesOf(keywords) {
    const value = keywords?.get(FabricVats.#GRANT_NAMES) ?? null;

    if (value === null) {
      return null;
    } else if (!(value instanceof FabricArray)) {
      throw FlanRuntimeError.optionClass(FabricVats.#GRANT_NAMES, ['Array'],
        value.className, 'keyword');
    }

    /** @type {Array<string>} */
    const result = [];

    const items = value.items();

    while (items.next()) {
      const name = items.element;

      if (name instanceof FabricSymbol) {
        result.push(name.string);
      } else if (name instanceof FabricString) {
        result.push(name.value);
      } else {
        throw FlanRuntimeError.optionWrongValue(FabricVats.#GRANT_NAMES,
          'an array of names, each a `symbol` or a `string`',
          (name === null)
            ? 'a hole'
            : `an element of class \`${MessageText.contentOf(name.className)}\``,
          'keyword');
      }
    }

    return result;
  }

  static {
    this._prot_keywordArgs('make', [FabricVats.#GRANT_NAMES]);
    Object.freeze(this);
  }
}
