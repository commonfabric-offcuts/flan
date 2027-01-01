import {
  BaseFabricValue, FabricClass, FabricObject, FabricRecord, FabricString
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { IdentifierUtil } from '@this/text-syntax';

import { FabricFileSystem } from '#x/FabricFileSystem';
import { FabricVat } from '#x/FabricVat';

/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/** @typedef {import('@this/error').FlanError} FlanError */
/** @typedef {import('#x/FabricVat').VatHandle} VatHandle */

/**
 * @typedef {{
 *   checkSupervisor: (supervisor: FabricObject) => void,
 *   make: (
 *     program: ?BaseFabricValue,
 *     iotaFactory: IotaFactory,
 *     forHost?: boolean,
 *     grant?: ?FabricRecord
 *   ) => VatHandle,
 *   makeOfPath: (
 *     path: string,
 *     fileSystem: FabricFileSystem,
 *     iotaFactory: IotaFactory,
 *     grant?: ?FabricRecord
 *   ) => VatHandle
 * }} VatFacility
 * The host's facility for making vats, which a `vats` object makes them
 * with: given the program (a `Program` AST, as a value; or `null` for a vat
 * which is to be given its program by its loader), the factory of the
 * making vat's identities (for the errors it raises there), whether a host
 * makes it (never, here), and the grant, a record of the making vat's (or
 * `null` for an empty one), which the program's free names are bound to, it
 * makes the vat, and gives its host side. It throws, as errors of the making
 * vat, what making it raises. `makeOfPath()` does so for the program at a path,
 * with its modules, given what reaches the files. `checkSupervisor()` throws if
 * an object can't be a vat's supervisor.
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
   *
   * @returns {Array<FlanError>} The failures to close the files which the vats
   *   had open, in the order they were closed.
   */
  endAll() {
    return this.madeHandles.flatMap((handle) => handle.end());
  }

  /**
   * Applies the model method `make`: makes a vat of the given program,
   * running none of it, which is for the made vat's `init`. The keyword
   * argument `grant`, a record, is what the vat is granted: each name the
   * program uses free is bound to the entry of that name, and one with no
   * entry is an unbound variable, located in the program. The keyword argument
   * `fileSystem` is what reaches the files, for a program given by its path,
   * and only for one. The keyword argument `supervisor` is an object which is
   * told of what becomes of the vat.
   *
   * @param {?BaseFabricValue} [program] The program, a `Program` AST; its path,
   *   or that of its project's directory, a `string` value; or `null` (the
   *   default) for none yet. An optional argument (see `_prot_optArgs()`).
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` (the default) for none.
   * @returns {FabricVat} The vat.
   * @throws {Error} Thrown (as a `FlanRuntimeError`) by the making of the
   *   vat, if `grant` is not a record, if `fileSystem` is not what the
   *   program needs, or if `supervisor` can't be one.
   */
  _model_make(program = null, keywords = null) {
    if (program !== null) {
      BaseFabricValue.mustBeValue(program);
    }

    const iotas      = this.#iotaFactory;
    const grant      = FabricVats.#grantOf(keywords);
    const fileSystem = FabricVats.#fileSystemFor(program, keywords);
    const supervisor = this.#supervisorOf(keywords);
    const handle     = (fileSystem === null)
      ? this.#maker.make(program, iotas, false, grant)
      : this.#maker.makeOfPath(/** @type {FabricString} */ (program).text,
        fileSystem, iotas, grant);

    this.#made.push(handle);

    const vat = new FabricVat(iotas.makeIota(), handle, iotas);

    if (supervisor !== null) {
      handle.supervise(supervisor, vat);
    }

    return vat;
  }

  /**
   * Gets the supervisor `make`'s keyword argument `supervisor` gives.
   *
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricObject} The supervisor, or `null` without the keyword.
   * @throws {FlanRuntimeError} Thrown if it is not an object, or lacks the
   *   method which one needs.
   */
  #supervisorOf(keywords) {
    const value = keywords?.get(FabricVats.#SUPERVISOR) ?? null;

    if ((value !== null) && !(value instanceof FabricObject)) {
      throw FlanRuntimeError.optionClass(FabricVats.#SUPERVISOR, ['Object'],
        value.className, 'keyword');
    } else if (value !== null) {
      this.#maker.checkSupervisor(value);
    }

    return value;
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

  /** @type {string} The keyword of what reaches the files `make` needs. */
  static #FILE_SYSTEM = 'fileSystem';

  /** @type {string} The keyword of `make`'s grant. */
  static #GRANT = 'grant';

  /** @type {string} The keyword of `make`'s supervisor. */
  static #SUPERVISOR = 'supervisor';

  /**
   * Gets what reaches the files which `make` needs, by its keyword argument
   * `fileSystem`, which it takes just where it is given a path.
   *
   * @param {?BaseFabricValue} program What `make` is given to make the vat of,
   *   or `null` for nothing.
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricFileSystem} The file system, or `null` if no path is
   *   given.
   * @throws {FlanRuntimeError} Thrown if there is only one of the two, or it is
   *   not a file system.
   */
  static #fileSystemFor(program, keywords) {
    const key   = FabricVats.#FILE_SYSTEM;
    const value = keywords?.get(key) ?? null;

    if ((value !== null) && !(value instanceof FabricFileSystem)) {
      throw FlanRuntimeError.optionClass(
        key, ['FileSystem'], value.className, 'keyword');
    } else if (program instanceof FabricString) {
      if (value === null) {
        throw FlanRuntimeError.ofProblem(
          'KeywordMissing', { callee: 'method', name: 'make', key });
      }
    } else if (value !== null) {
      throw FlanRuntimeError.methodArgValue('make', 1,
        `a path, a \`String\`, with \`${key}\``,
        (program === null)
          ? 'none'
          : `a value of class \`${IdentifierUtil.loneNameTextOf(program.className)}\``);
    }

    return value;
  }

  /**
   * Gets the grant `make`'s keyword argument `grant` gives.
   *
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricRecord} The grant, or `null` without the keyword.
   * @throws {FlanRuntimeError} Thrown if it is not a record.
   */
  static #grantOf(keywords) {
    const value = keywords?.get(FabricVats.#GRANT) ?? null;

    if ((value !== null) && !(value instanceof FabricRecord)) {
      throw FlanRuntimeError.optionClass(FabricVats.#GRANT, ['Record'],
        value.className, 'keyword');
    }

    return value;
  }

  static {
    this._prot_keywordArgs('make',
      [FabricVats.#FILE_SYSTEM, FabricVats.#GRANT, FabricVats.#SUPERVISOR]);
    this._prot_optArgs('make', 1);
    Object.freeze(this);
  }
}
