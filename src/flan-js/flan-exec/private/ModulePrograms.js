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
   * for a module which exports nothing. Each reference to a name has the span
   * of the name's definition, to locate the error of one which is `void`.
   *
   * @param {Program} program The module's program.
   * @param {Array<Import>} imports The imports to keep.
   * @returns {Program} The program giving its exports' record.
   */
  static withExportsRecord(program, imports) {
    const { exports } = program;
    const body        = /** @type {*} */ (program.body);
    const definitions = TopLevelBlocks.definitionsOf(body);
    const spanOf      = (/** @type {string} */ name) =>
      definitions.find((d) => d.name === name)?.span ?? null;

    const record = (exports.length === 0)
      ? Literal.of(new FabricRecord([]))
      : Call.of(Intrinsics.of(), ModulePrograms.#RECORD_METHOD,
        exports.flatMap((e) =>
          [Literal.of(new FabricSymbol(e)), VarRef.of(e, spanOf(e))]));

    return Program.of(imports, TopLevelBlocks.withResult(body, record),
      program.span, program.doc);
  }

  static {
    Object.freeze(this);
  }
}
