import { FabricRecord, IotaFactory } from '@this/data-model';
import { FlanAstError, FlanRuntimeError } from '@this/error';
import { FlanAst, FreeVariables, Program, VarRef } from '@this/flan-ast';
import { VatMains } from '@this/flan-parse';
import { BuiltIns } from '@this/std-builtins';
import { FabricBreaker, FabricFileSystem, FabricVats } from '@this/std-core';

import { VatHandle } from '#p/VatHandle';
import { VatSides } from '#p/VatSides';
import { ImportSources } from '#x/ImportSources';
import { Vat } from '#x/Vat';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricFunction} FabricFunction */
/**
 * @typedef {{ path?: string, start?: number, length?: number }} ErrorSpan
 * A span, as the AST's nodes give them.
 */
/** @typedef {import('@this/std-core').FileOpener} FileOpener */
/** @typedef {import('#p/VatSides').VatSide} VatSide */

/**
 * The host's facility for making vats (see `FabricVats` and the manual's
 * page on `vats`), as a host grants it with `StandardImports.of({ vats })`.
 * A vat made here is a new `Vat`, its program prepared in it and its top
 * level evaluated once, which gives its main function; a call of the vat
 * calls that, synchronously, its arguments and result crossing between the
 * vats.
 *
 * * What the new vat's `cap:` holds is granted from what the making vat
 *   holds, each value crossing into the new vat as values cross between
 *   vats (see `VatSides`); and the vat-made capabilities by their names,
 *   each of which the new vat makes its own of: `fileSystem`, around the
 *   same host file opener; `vats`, around this facility; and an exit
 *   breaker (under any name), a new one, which ends the new vat.
 * * The arguments and the result of a call of the vat cross the same way,
 *   objects among them: an object of one vat is a forwarder in the other.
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
  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * Makes a vat.
   *
   * @param {BaseFabricValue} program The program, a `Program` AST, as a
   *   value.
   * @param {?FabricRecord} cap What the vat's `cap:` is granted, or `null`
   *   for nothing.
   * @param {IotaFactory} iotaFactory The factory of the making vat's
   *   identities, for the errors it raises there.
   * @param {boolean} [forHost] Whether a host is making the vat to run it
   *   directly (see `VatHandle#runFromHost()`), in which case an error in
   *   preparing the program reaches it as it is, located in the program's
   *   text, which the host has.
   * @returns {VatHandle} The vat's host side (see `FabricVat`).
   * @throws {FlanRuntimeError} Thrown if the program is not one, or has an
   *   unbound variable or an import of what is not there; the last two say
   *   where in the program by their problems' fact `span`, except that a
   *   host gets an import's error as it is, located by its own span.
   */
  make(program, cap, iotaFactory, forHost = false) {
    const desugared = VatMaker.#programOf(program);
    const iotas     = new IotaFactory();
    const vat       = new Vat(VatMaker.#importsOf(cap,
      VatSides.of(iotaFactory), VatSides.of(iotas)), iotas);
    const unbound   = FreeVariables.occurrencesOf(desugared)[0];

    if (unbound !== undefined) {
      // Located in the made program's text by a fact, which the making vat
      // may not have, rather than by the error's own span.
      throw FlanRuntimeError.unboundVariable(
        VarRef.referenceTextOf(unbound.name),
        VatMaker.#spanIn(unbound, desugared));
    }

    let prepared;

    try {
      prepared = vat.prepareProgram(desugared);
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

    const init = /** @type {FabricFunction} */
      (prepared.evaluateElseNull(vat.globalEnvironment));

    return new VatHandle(vat, init, iotaFactory);
  }

  //
  // Static members
  //

  /** @type {VatMaker} The standard instance, which a host grants. */
  static STANDARD = new VatMaker();


  /**
   * Gets the import resolution a new vat is made from, from what its `cap:`
   * is granted: each value crossing into the new vat, but the vat-made
   * capabilities, of which the vat makes its own.
   *
   * @param {?FabricRecord} cap What it is granted, or `null` for nothing.
   * @param {VatSide} from The making vat.
   * @param {VatSide} to The new vat, not yet made.
   * @returns {ImportSources} The resolution.
   */
  static #importsOf(cap, from, to) {
    /** @type {Array<[string, BaseFabricValue]>} */
    const entries    = [];
    /** @type {?FileOpener} */
    let   fileOpener = null;
    /** @type {?VatMaker} */
    let   vatMaker   = null;

    for (const [name, value] of cap?.entries() ?? []) {
      if ((value instanceof FabricFileSystem) && (name === 'fileSystem')) {
        fileOpener = value.opener;
      } else if ((value instanceof FabricVats) && (name === FabricVats.NAME)) {
        vatMaker = /** @type {VatMaker} */ (value.maker);
      } else if ((value instanceof FabricBreaker) && value.isExit) {
        // A new exit breaker, which ends the new vat. Only it: the host
        // objects made alongside it (a terminal object, which is always
        // made) are not granted.
        const exit = BuiltIns.makeHostObjects({ exit: true })
          .get(FabricBreaker.EXIT_NAME);

        entries.push([name, /** @type {BaseFabricValue} */ (exit)]);
      } else {
        entries.push([name, VatSides.cross(value, from, to)]);
      }
    }

    return ImportSources.CORE
      .with(Vat.CAP_SOURCE, new FabricRecord(entries))
      .withFileOpener(fileOpener)
      .withVatMaker(vatMaker);
  }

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
   * Gets the program a vat is made from: the given one, as a `Program`,
   * desugared (`VatMains`) so that its body evaluates to the init function.
   *
   * @param {BaseFabricValue} value The program, as a value.
   * @returns {Program} The desugared program.
   * @throws {FlanRuntimeError} Thrown if it is not a program, or not one a
   *   vat can be made from.
   */
  static #programOf(value) {
    try {
      const program = (value instanceof Program)
        ? value
        : FlanAst.programFromValue(value);

      return VatMains.programOf(program);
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
