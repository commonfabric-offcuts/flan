/** @typedef {import('./ModuleReader.js').ReaderLibrary} ReaderLibrary */

/**
 * The guards which a skeleton names, as values, to ask what they accept. A
 * skeleton never runs, since each of its exports is a `throw`. So we make a
 * program of what is left, its imports and its guards, whose result is the
 * guard asked for, and evaluate that, with nothing granted to it.
 * Runtime-neutral.
 */
export class GuardValues {
  /** @type {ReaderLibrary} The library. */
  #library;

  /** @type {ReadonlyArray<*>} The skeleton's `Import` nodes. */
  #imports;

  /** @type {ReadonlyArray<*>} The `VarDef` nodes of its guards. */
  #guards;

  /**
   * Constructs an instance.
   *
   * @param {ReaderLibrary} library The library.
   * @param {ReadonlyArray<*>} imports The skeleton's `Import` nodes.
   * @param {ReadonlyArray<*>} guards The `VarDef` nodes of its guards, in
   *   order.
   */
  constructor(library, imports, guards) {
    this.#library = library;
    this.#imports = Object.freeze([...imports]);
    this.#guards  = Object.freeze([...guards]);
    Object.freeze(this);
  }

  /**
   * Finds whether a guard accepts a value.
   *
   * @param {string} name The guard's name, as the skeleton's text has it.
   * @param {*} value The value.
   * @returns {?boolean} Whether it does, or `null` if it cannot be asked: it
   *   throws, as one which just describes a type does (see `GuardTypes`).
   */
  acceptsElseNull(name, value) {
    const {
      Block, FabricGuard, FlanRuntimeError, ImportSources, Program, VarRef, Vat
    } = this.#library;
    const vat     = new Vat(ImportSources.CORE);
    const program = Program.of([...this.#imports], Block.of(
      [], VarRef.of(name), null, null, [...this.#guards]));
    const guard   = vat.prepareProgram(program).evaluate(vat.globalEnvironment);

    try {
      return FabricGuard.memberAccepts(guard, value);
    } catch (e) {
      if (e instanceof FlanRuntimeError) {
        return null;
      }

      throw e;
    }
  }

  static {
    Object.freeze(this);
  }
}
