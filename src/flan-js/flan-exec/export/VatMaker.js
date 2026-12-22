import { FabricRecord, IotaFactory } from '@this/data-model';
import { FlanAstError, FlanRuntimeError } from '@this/error';
import { FlanAst, FreeVariables, Program, VarRef } from '@this/flan-ast';
import { VatMains } from '@this/flan-parse';

import { IotaPlan } from '#p/IotaPlan';
import { VatHandle } from '#p/VatHandle';
import { VatSides } from '#p/VatSides';
import { ImportSources } from '#x/ImportSources';
import { Vat } from '#x/Vat';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricFunction} FabricFunction */
/** @typedef {import('@this/flan-parse').VatProgram} VatProgram */
/**
 * @typedef {{ path?: string, start?: number, length?: number }} ErrorSpan
 * A span, as the AST's nodes give them.
 */

/**
 * The host's facility for making vats (see `FabricVats` and the manual's
 * page on `vats`), as a host grants it with `StandardImports.of({ vats })`.
 * A vat made here is a new `Vat`, its program desugared (see `VatMains`) and
 * prepared in it, the program's free names bound to the vat's grant, and the
 * desugaring's body evaluated once, which gives its init function and runs
 * none of the program.
 *
 * * The grant crosses into the new vat as values cross between vats (see
 *   `VatSides`): data as it is, a built-in capability (a stream, the
 *   terminal, `fileSystem`, `vats`) made again in the new vat, and any
 *   other object as a forwarder. All of it does, what the program does not
 *   use included.
 * * Its initialization calls the init function with the arguments it is
 *   given, which cross into the vat the same way, and gives the vat's face,
 *   which crosses back so. (For a top-level program they are how its results
 *   are written, which it cannot reach.)
 * * The arguments and the result of a call through a forwarder cross the
 *   same way.
 * * An error the new vat's program raises and does not catch ends the
 *   call, and is made again, as an `Error` of the calling vat, of the same
 *   problem and stack (and cause, made again too).
 * * The new vat ends, and every later call of it raises the same
 *   `VatEnded` error, when its program calls `exit`, raises an error which
 *   ends the run, or meets an engine failure (an error which is no
 *   `FlanError`, such as a stack overflow's `RangeError`), or an internal
 *   error. The `VatEnded` error's cause is an `Error` of the problem which
 *   ended it.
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
   * Makes a vat.
   *
   * @param {BaseFabricValue} program The program, a `Program` AST, as a
   *   value.
   * @param {IotaFactory} iotaFactory The factory of the making vat's
   *   identities, for the errors it raises there.
   * @param {boolean} [forHost] Whether a host is making the vat, as a tool
   *   makes one of its user's program, in which case an error in
   *   preparing the program reaches it as it is, located in the program's
   *   text, which the host has.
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
    const given     = VatMaker.#givenProgramOf(program);
    const parts     = VatMaker.#partsOf(given);
    const iotas     = new IotaFactory();
    const vat       = new Vat(this.#sources, iotas);
    const granted   = grant ?? VatMaker.#EMPTY_GRANT;
    const unbound   = FreeVariables.occurrencesOf(given)
      .find((occurrence) => (granted.getElseNull(occurrence.name) === null));

    if (unbound !== undefined) {
      // Located in the made program's text by a fact, which the making vat
      // may not have, rather than by the error's own span.
      throw FlanRuntimeError.unboundVariable(
        VarRef.referenceTextOf(unbound.name),
        VatMaker.#spanIn(unbound, given));
    }

    let prepared;

    try {
      prepared = vat.prepareProgram(
        parts.program, IotaPlan.forDesugaring(parts));
    } catch (e) {
      // An error located in the program (an import of what is not there)
      // is reported at the making of the vat, whose program's text the
      // making vat may not have: its span becomes a fact of its problem.
      if (!forHost && (e instanceof FlanRuntimeError) && (e.value === null)
          && (e.problem !== null)) {
        throw FlanRuntimeError.ofProblem(e.problem.name,
          { ...e.problem.facts, span: e.span });
      }

      throw e;
    }

    const crossed = /** @type {FabricRecord} */ (VatSides.cross(
      granted, VatSides.of(iotaFactory), VatSides.of(iotas)));
    const init    = /** @type {FabricFunction} */ (
      prepared.evaluateElseNull(vat.environmentFor(given, crossed)));

    return new VatHandle(vat, given, init, iotaFactory);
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
   * Gets the span of a node of a program, its path inherited from the
   * program if it has none of its own (see the manual's AST spans).
   *
   * @param {VarRef} node The node.
   * @param {Program} program The program.
   * @returns {?ErrorSpan} The span, or `null` if the node has none.
   */
  static #spanIn(node, program) {
    const span = node.span;
    const path = program.span?.path;

    return ((span === null) || (span.path !== undefined)
        || (path === undefined))
      ? span
      : { ...span, path };
  }

  /**
   * Gets the given program, as a `Program`.
   *
   * @param {BaseFabricValue} value The program, as a value.
   * @returns {Program} The program.
   * @throws {FlanRuntimeError} Thrown if it is not a program.
   */
  static #givenProgramOf(value) {
    return VatMaker.#asMakeArg(() => ((value instanceof Program)
      ? value
      : FlanAst.programFromValue(value)));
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
    return VatMaker.#asMakeArg(() => VatMains.vatProgramOf(program));
  }

  /**
   * Calls a function, making an AST error it throws the error of `make`'s
   * argument which is not a `Program`.
   *
   * @template T
   * @param {() => T} func The function.
   * @returns {T} What it gives.
   */
  static #asMakeArg(func) {
    try {
      return func();
    } catch (e) {
      if (e instanceof FlanAstError) {
        throw FlanRuntimeError.ofProblem('ArgNotWellFormed', {
          callee: 'method', name: 'make', index: 1,
          expected: 'a `Program`', why: e.message
        });
      }

      throw e;
    }
  }

  static {
    Object.freeze(this);
  }
}
