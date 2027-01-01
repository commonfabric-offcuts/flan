import {
  FabricFunction, FabricObject, FabricPickle, FabricRecord, FabricString,
  IotaFactory, SystemIotas
} from '@this/data-model';
import { FlanAst, Program, Project } from '@this/flan-ast';
import { VatMains } from '@this/flan-parse';
import { FabricError, FabricFileSystem, FabricLoader } from '@this/std-core';

import { ErrorValues } from '#p/ErrorValues';
import { Frames } from '#p/Frames';
import { IotaPlan } from '#p/IotaPlan';
import { VatHandle } from '#p/VatHandle';
import { VatLoader } from '#p/VatLoader';
import { VatSides } from '#p/VatSides';
import { ImportSources } from '#x/ImportSources';
import { Vat } from '#x/Vat';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/error').FlanRuntimeError} FlanRuntimeError */
/** @typedef {import('@this/flan-parse').VatProgram} VatProgram */
/**
 * @typedef {import('#x/PreparedExpression').PreparedExpression}
 *   PreparedExpression
 */

/**
 * The host's facility for making vats (see `FabricVats` and the manual's
 * page on `vats`), as a host grants it with `StandardImports.of({ vats })`.
 * A vat made here is a new `Vat`, its program desugared (see `VatMains`) and
 * prepared in it, the program's free names bound to the vat's grant. Nothing is
 * evaluated until its initialization. A vat can be made with no program, and
 * given one after that, with modules of its own (see `VatLoader`).
 *
 * * The grant crosses into the new vat as values cross between vats (see
 *   `VatSides`): data as it is, a built-in capability (a stream, the
 *   terminal, `fileSystem`, `vats`) made again in the new vat, and any
 *   other object as a forwarder. All of it does, what the program does not
 *   use included.
 * * Its initialization evaluates the desugaring's body once, which gives its
 *   init function. It then calls that with the arguments it is given, which
 *   cross into the vat the same way, and gives the vat's face, which crosses
 *   back so. (For a top-level program they are how its results
 *   are written, which it cannot reach.)
 * * The arguments and the result of a call through a forwarder cross the
 *   same way.
 * * An error the new vat's program raises and does not catch ends the
 *   call, and is made again, as an `Error` of the calling vat, of the same
 *   problem and stack (and cause, made again too).
 * * The new vat ends, and every later call of it raises the same
 *   `VatEnded` error, when its program calls `exit`, raises an error which ends
 *   the run, or has an engine failure (an error which is not a `FlanError`,
 *   such as a stack overflow's `RangeError`), or an internal error. The
 *   `VatEnded` error's cause is an `Error` of the problem which ended it.
 */
export class VatMaker {
  /** @type {ImportSources} The resolution the vats are made of. */
  #sources;

  /**
   * Constructs an instance. Use {@link VatMaker.STANDARD} or {@link
   * VatMaker.SYSTEM} rather than calling this directly.
   *
   * @param {ImportSources} [sources] The resolution the vats are made of
   *   (`ImportSources.CORE` by default).
   */
  constructor(sources = ImportSources.CORE) {
    this.#sources = sources;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Checks that an object can be the supervisor of a vat.
   *
   * @param {FabricObject} supervisor The object, as a value of the making vat.
   * @throws {FlanRuntimeError} Thrown if it lacks the method which one needs.
   */
  checkSupervisor(supervisor) {
    VatSides.checkSupervisor(supervisor);
  }

  /**
   * Makes a vat.
   *
   * @param {?BaseFabricValue} program The program, a `Program` AST, as a
   *   value; or `null` for none yet, in which case the vat's loader is to be
   *   given one.
   * @param {IotaFactory} iotaFactory The factory of the making vat's
   *   identities, for the errors it raises there.
   * @param {boolean} [forHost] Whether a host is making the vat, as a tool
   *   makes one of its user's program, in which case an error in
   *   preparing the program reaches it as it is, located in the program's
   *   text, which the host has. What `iotaFactory` makes the identities of is
   *   then the host's, which is not a vat, so that the vat's program may call
   *   the host's functions while the host waits on it (see `VatSide#isHost`).
   * @param {?FabricRecord} [grant] What the vat is granted, as values of the
   *   making vat: what the program's free names are bound to, each to the
   *   entry of that name; or `null` (the default) for an empty record.
   * @returns {VatHandle} The vat's host side (see `FabricVat`).
   * @throws {FlanRuntimeError} Thrown if the program is not one, or has an
   *   unbound variable (a free name which the grant has no entry for) or an
   *   import of what is not there; the last two say where in the program by
   *   their problems' fact `span`, except that a host gets an import's error
   *   as it is, located by its own span.
   */
  make(program, iotaFactory, forHost = false, grant = null) {
    const given     = (program === null)
      ? null
      : VatMaker.#givenProgramOf(program);
    const parts     = (given === null) ? null : VatMaker.#partsOf(given);
    const iotas     = new IotaFactory();
    const vat       = new Vat(this.#sources, iotas);
    const makerSide = VatSides.of(iotaFactory);
    const granted   = grant ?? VatMaker.#EMPTY_GRANT;

    if (forHost) {
      makerSide.isHost = true;
    }

    const prepared = ((given === null) || (parts === null))
      ? null
      : VatMaker.#preparedOf(vat, given, parts, granted, forHost);
    const crossed  = /** @type {FabricRecord} */ (VatSides.cross(
      granted, makerSide, VatSides.of(iotas)));
    const loader   = new VatLoader(vat, crossed);

    if ((given !== null) && (prepared !== null)) {
      loader.setProgram(given, prepared);
    }

    return new VatHandle(vat, loader, iotaFactory);
  }

  /**
   * Makes a vat of the program at a path, and of the modules of its project, if
   * it is one's. System Flan finds and reads the files, in the making vat, by
   * the module `sys:vatFiles`. What it uses for that takes no number of that
   * vat's sequence, and no program can reach it.
   *
   * @param {string} path The path of a project's directory, or of a program's
   *   file.
   * @param {FabricFileSystem} fileSystem What reaches the files, of the making
   *   vat.
   * @param {IotaFactory} iotaFactory The factory of the making vat's
   *   identities.
   * @param {?FabricRecord} [grant] What the vat is granted, as {@link #make}
   *   takes it.
   * @returns {VatHandle} The vat's host side.
   * @throws {FlanRuntimeError} Thrown if the files are not to be had, or have
   *   something wrong with them: `VatNotMade`, whose cause is the error itself.
   */
  makeOfPath(path, fileSystem, iotaFactory, grant = null) {
    const maker  = /** @type {Vat} */ (VatSides.of(iotaFactory).vat);
    const load   = /** @type {FabricFunction} */ (
      maker.systemModule('vatFiles').getElseNull('load'));
    const handle = this.make(null, iotaFactory, false, grant);
    const iotas  = /** @type {*} */ (SystemIotas.INTERNAL);
    const files  = new FabricFileSystem(
      iotas.makeIota(), iotas, fileSystem.opener);
    const loader = new FabricLoader(iotas.makeIota(), iotas, {
      exportsOf: handle.exportsOf.bind(handle),
      loader:    () => VatMaker.#fileLoaderOf(handle.loader())
    });

    try {
      FabricObject.noteCallback();

      const failure = /** @type {?FabricRecord} */ (
        load.call([loader, new FabricString(path), files]));

      if (failure !== null) {
        throw VatMaker.#notMade(path, failure);
      }

      return handle;
    } finally {
      // One is still open only if it couldn't be read, and then that is the
      // failure there is to report.
      void files.closeAll();
    }
  }

  //
  // Static members
  //

  /** @type {VatMaker} The standard instance, which a host grants. */
  static STANDARD = new VatMaker();

  /**
   * @type {VatMaker} Internal: for `@this/flan-system` only, never for a
   * host. The instance of system Flan, whose vats have the `sys:` sources
   * (see `ImportSources.SYSTEM`): for the implementation's own programs,
   * and never granted.
   */
  static SYSTEM = new VatMaker(ImportSources.SYSTEM);

  /** @type {FabricRecord} The grant of a vat which is granted nothing. */
  static #EMPTY_GRANT = new FabricRecord([]);

  /**
   * Gets what gives a vat the code which is in files. It takes the program of a
   * file which is no project's too, which it tells by the path.
   *
   * @param {VatLoader} loader What adds code to the vat.
   * @returns {import('@this/std-core').CodeLoader} It.
   */
  static #fileLoaderOf(loader) {
    return Object.freeze({
      addModule:  loader.addModule.bind(loader),
      addName:    loader.addName.bind(loader),
      addProgram: (/** @type {BaseFabricValue} */ program,
          /** @type {?string} */ path) => {
        const name = /** @type {string} */ (path);

        return Project.isProjectFile(name)
          ? loader.addProgram(program, name)
          : loader.addLoneProgram(program, name);
      },
      fail:       loader.fail.bind(loader),
      needNext:   loader.needNext
    });
  }

  /**
   * Gets the given program, as a `Program`.
   *
   * @param {BaseFabricValue} value The program, as a value.
   * @returns {Program} The program.
   * @throws {FlanRuntimeError} Thrown if it is not a program, or if it
   *   declares a project.
   */
  static #givenProgramOf(value) {
    return VatLoader.programArg('make', 1, () => {
      const program = (value instanceof Program)
        ? value
        : FlanAst.programFromValue(value);

      FlanAst.checkNoProject(program, 'vat');

      return program;
    });
  }

  /**
   * Makes the error that a vat can't be made of what is at a path, as the
   * built-in which was called has it.
   *
   * @param {string} path The path.
   * @param {FabricRecord} failure What `load()` of `sys:vatFiles` gives.
   * @returns {FlanRuntimeError} The error's carrier.
   */
  static #notMade(path, failure) {
    const iotas   = SystemIotas.INTERNAL;
    const why     = /** @type {FabricString} */ (failure.getElseNull('why'));
    const problem = /** @type {?FabricPickle} */ (
      failure.getElseNull('problem'));
    const stack   = Frames.captureInBuiltIn();
    const cause   = (problem === null)
      ? null
      : new FabricError(iotas.makeIota(), problem, null, stack);

    return new FabricError(iotas.makeIota(),
      ErrorValues.problemValueOf('VatNotMade', { path, why: why.text }),
      cause, stack).carrier;
  }

  /**
   * Prepares the program of a vat which is being made.
   *
   * @param {Vat} vat The vat.
   * @param {Program} given The program, as given.
   * @param {VatProgram} parts It, desugared.
   * @param {FabricRecord} granted Its grant, as values of the making vat.
   * @param {boolean} forHost Whether a host is making the vat.
   * @returns {PreparedExpression} What gives the program's init function.
   * @throws {FlanRuntimeError} Thrown as {@link #make} does.
   */
  static #preparedOf(vat, given, parts, granted, forHost) {
    VatLoader.checkBound(given, granted);

    try {
      return vat.prepareProgram(parts.program, IotaPlan.forDesugaring(parts));
    } catch (e) {
      // An error located in the program (an import of what is not there)
      // is reported at the making of the vat.
      throw forHost ? e : VatLoader.locatedByFact(e);
    }
  }

  /**
   * Gets the program a vat is made from: the given one, desugared
   * (`VatMains`) so that its body evaluates to the init function.
   *
   * @param {Program} program The program.
   * @returns {VatProgram} The desugared program, and what was added.
   * @throws {FlanRuntimeError} Thrown if it is not one a vat can be made
   *   from.
   */
  static #partsOf(program) {
    return VatLoader.programArg('make', 1, () => VatMains.vatProgramOf(program));
  }

  static {
    Object.freeze(this);
  }
}
