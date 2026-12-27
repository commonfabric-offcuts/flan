import { FabricRecord, FabricSymbol } from '@this/data-model';
import {
  Call, Intrinsics, Literal, Program, TopLevelBlocks, VarRef
} from '@this/flan-ast';

/** @typedef {import('@this/flan-ast').Import} Import */

/**
 * What a module's program is made into, so that evaluating it gives what the
 * module exports.
 */
export class ModulePrograms {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {string} The intrinsics object's method which makes a record of
   * keys and values.
   */
  static #RECORD_METHOD = 'record';

  /**
   * Makes a module's program into one which gives the record of its
   * exports: its body, with the record as the result of its innermost
   * top-level block (see `TopLevelBlocks`), where each exported name is in
   * scope; `intrinsics.record(@<name>, <name>, ...)`, or the empty record
   * for a module which exports nothing. No export is `void` (see
   * `Program.exportProblemOf()`).
   *
   * @param {Program} program The module's program.
   * @param {Array<Import>} imports The imports to keep.
   * @returns {Program} The program giving its exports' record.
   */
  static withExportsRecord(program, imports) {
    const { exports } = program;

    const record = (exports.length === 0)
      ? Literal.of(new FabricRecord([]))
      : Call.of(Intrinsics.of(), ModulePrograms.#RECORD_METHOD,
        exports.flatMap((e) =>
          [Literal.of(new FabricSymbol(e)), VarRef.of(e)]));

    return Program.of(imports,
      TopLevelBlocks.withResult(/** @type {*} */ (program.body), record),
      program.span, program.doc);
  }

  static {
    Object.freeze(this);
  }
}
