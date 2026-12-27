import {
  FabricBoolean, FabricNull, FabricRecord, FabricSymbol
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import {
  Call, FlanAst, If, Intrinsics, IsVoid, Literal, Program, TopLevelBlocks,
  VarDef, VarRef
} from '@this/flan-ast';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/flan-ast').FlanExpression} FlanExpression */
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
   * @type {string} The key of the record of exports, in what a program which
   * {@link #withCheckedExports} makes gives.
   */
  static #EXPORTS_KEY = 'exports';

  /**
   * @type {string} The key of the record which says of each export that may be
   * `void` whether it is, in what a program which {@link #withCheckedExports}
   * makes gives.
   */
  static #VOIDS_KEY = 'voids';

  /**
   * Gets the record of a module's exports from what the program gives which
   * {@link #withCheckedExports} made of the module's.
   *
   * @param {Program} program The module's program, as it was.
   * @param {BaseFabricValue} value What the program which was made of it gives.
   * @returns {FabricRecord} The record.
   * @throws {FlanRuntimeError} Thrown if an export is `void`, for the first
   *   which is, located at its definition.
   */
  static checkedExportsOf(program, value) {
    const record    = /** @type {FabricRecord} */ (value);
    const optionals = ModulePrograms.#optionalsOf(program);

    if (optionals.length === 0) {
      return record;
    }

    const voids = /** @type {FabricRecord} */ (
      record.getElseNull(ModulePrograms.#VOIDS_KEY));

    for (const definition of optionals) {
      const { name } = definition;

      if (voids.getElseNull(name) === FabricBoolean.TRUE) {
        throw FlanRuntimeError.withSpan(
          FlanRuntimeError.voidExport(VarRef.referenceTextOf(name)),
          FlanAst.nearestSpanOf(program, definition));
      }
    }

    return /** @type {FabricRecord} */ (
      record.getElseNull(ModulePrograms.#EXPORTS_KEY));
  }

  /**
   * Makes a module's program into one which gives the record of its exports, as
   * {@link #withExportsRecord} does, but which causes no error for one which is
   * `void`. {@link #checkedExportsOf} gets the record from what it gives. If
   * any of the exports may be `void`, that is a record of two: the exports',
   * with `null` for each `void`, and one which says of each of those which may
   * be `void` whether it is.
   *
   * @param {Program} program The module's program.
   * @param {Array<Import>} imports The imports to keep.
   * @returns {Program} The program.
   */
  static withCheckedExports(program, imports) {
    const names = new Set(
      ModulePrograms.#optionalsOf(program).map(({ name }) => name));

    if (names.size === 0) {
      return ModulePrograms.withExportsRecord(program, imports);
    }

    const recordOf = ModulePrograms.#recordOf;
    const exports  = recordOf(program.exports.map((name) => [name,
      names.has(name)
        ? If.of(IsVoid.of(VarRef.of(name)), Literal.of(FabricNull.INSTANCE),
          VarRef.of(name))
        : VarRef.of(name)]));
    const voids    =
      recordOf([...names].map((name) => [name, IsVoid.of(VarRef.of(name))]));

    return ModulePrograms.#withResult(program, imports, recordOf([
      [ModulePrograms.#EXPORTS_KEY, exports],
      [ModulePrograms.#VOIDS_KEY,   voids]
    ]));
  }

  /**
   * Makes a module's program into one which gives the record of its
   * exports: its body, with the record as the result of its innermost
   * top-level block (see `TopLevelBlocks`), where each exported name is in
   * scope; `intrinsics.record(@<name>, <name>, ...)`, or the empty record
   * for a module which exports nothing. An export which is `void` is an error
   * of that call.
   *
   * @param {Program} program The module's program.
   * @param {Array<Import>} imports The imports to keep.
   * @returns {Program} The program giving its exports' record.
   */
  static withExportsRecord(program, imports) {
    return ModulePrograms.#withResult(program, imports,
      ModulePrograms.#recordOf(
        program.exports.map((name) => [name, VarRef.of(name)])));
  }

  /**
   * Gets the definitions of what a module exports which may be `void`.
   *
   * @param {Program} program The module's program.
   * @returns {Array<VarDef>} The definitions, in order.
   */
  static #optionalsOf(program) {
    const exports = new Set(program.exports);

    return TopLevelBlocks.definitionsOf(/** @type {*} */ (program.body))
      .filter((d) => (d instanceof VarDef) && d.opt && exports.has(d.name));
  }

  /**
   * Makes the expression for a record.
   *
   * @param {Array<[string, FlanExpression]>} entries The key and the value of
   *   each entry.
   * @returns {FlanExpression} The expression.
   */
  static #recordOf(entries) {
    return (entries.length === 0)
      ? Literal.of(new FabricRecord([]))
      : Call.of(Intrinsics.of(), ModulePrograms.#RECORD_METHOD,
        entries.flatMap(([key, value]) =>
          [Literal.of(new FabricSymbol(key)), value]));
  }

  /**
   * Makes a module's program into one with a result.
   *
   * @param {Program} program The module's program.
   * @param {Array<Import>} imports The imports to keep.
   * @param {FlanExpression} result The result.
   * @returns {Program} The program.
   */
  static #withResult(program, imports, result) {
    return Program.of(imports,
      TopLevelBlocks.withResult(/** @type {*} */ (program.body), result),
      program.span, program.doc);
  }

  static {
    Object.freeze(this);
  }
}
