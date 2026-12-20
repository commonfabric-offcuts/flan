import { ModuleReader } from './ModuleReader.js';
import { ReferenceProblems } from './ReferenceProblems.js';

/** @typedef {import('./ModuleReader.js').ReaderLibrary} ReaderLibrary */
/**
 * @typedef {import('./ReferenceNamespace.js').ReferenceNamespace}
 *   ReferenceNamespace
 */
/**
 * @typedef {{ sourcePath: string, text: string }} TypeSourceFile
 * A file of system Flan: its path relative to the project directory, and its
 * text.
 */
/**
 * @typedef {{ scheme: string, name: string, module: ?TypeSourceFile,
 *   skeleton: ?TypeSourceFile, builtIns: ReadonlyMap<string, *> }}
 *   TypeNamespaceFacts
 * An import source to read: its scheme and name, its module and its skeleton
 * (each `null` if it has none, but not both), and its built-in members, by
 * name.
 */

/**
 * The reading of one import source into the reference's model, a
 * `ReferenceNamespace`, from its module, its skeleton, or both. With both, the
 * skeleton declares what is built in, the module defines the rest, and the
 * namespace's doc is the module's. So each member of the source is in just one
 * of them, which we check here, but for what `SkeletonChecker` does.
 * Runtime-neutral.
 */
export class NamespaceReader {
  /** @type {ReaderLibrary} The library. */
  #library;

  /** @type {TypeNamespaceFacts} The import source. */
  #facts;

  /** @type {Array<string>} The problems found so far. */
  #problems = [];

  /**
   * Constructs an instance.
   *
   * @param {ReaderLibrary} library The library.
   * @param {TypeNamespaceFacts} facts The import source.
   */
  constructor(library, facts) {
    this.#library = library;
    this.#facts   = facts;
    Object.freeze(this);
  }

  /**
   * Reads the import source.
   *
   * @returns {ReferenceNamespace} The namespace.
   * @throws {ReferenceProblems} Thrown if the reference cannot be made from
   *   its files as they are.
   */
  read() {
    const { scheme, name, module, skeleton, builtIns } = this.#facts;
    const ofSkeleton = this.#readFile(skeleton, {
      skeletonOf:     builtIns,
      isBesideModule: module !== null
    });
    const ofModule   = this.#readFile(module, { skeleton: ofSkeleton });

    if (module !== null) {
      const source = `\`${scheme}:${name}\``;

      if ((skeleton === null) && (builtIns.size !== 0)) {
        const names = [...builtIns.keys()].map((key) => `\`${key}\``);

        this.#problems.push(`${source}: A skeleton must declare what is built `
          + `in beside the module: ${names.join(', ')}.`);
      }

      for (const item of ofModule?.exports ?? []) {
        if (builtIns.has(item.name)) {
          this.#problems.push(`${source}: Cannot export \`${item.name}\` from `
            + 'the module: it is built in.');
        }
      }
    }

    if (this.#problems.length !== 0) {
      throw new ReferenceProblems(this.#problems);
    }

    return /** @type {ReferenceNamespace} */ (ofModule ?? ofSkeleton);
  }

  /**
   * Reads one of the files, noting any problems.
   *
   * @param {?TypeSourceFile} file The file, or `null` for none.
   * @param {object} facts What `ModuleReader` is told of it beside its path
   *   and its text.
   * @returns {?ReferenceNamespace} What it declares, or `null` if it has
   *   problems, or if there is no file.
   */
  #readFile(file, facts) {
    if (file === null) {
      return null;
    }

    const { scheme, name } = this.#facts;

    try {
      return new ModuleReader(this.#library,
        { scheme, name, ...file, builtInNames: [], ...facts }).read();
    } catch (e) {
      if (e instanceof ReferenceProblems) {
        this.#problems.push(...e.problems);
      } else if (e instanceof this.#library.FlanSyntaxError) {
        this.#problems.push(/** @type {*} */ (e).message);
      } else {
        throw e;
      }

      return null;
    }
  }

  static {
    Object.freeze(this);
  }
}
