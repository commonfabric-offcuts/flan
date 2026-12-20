import { BuiltInClass } from './BuiltInClass.js';
import { ModuleReader } from './ModuleReader.js';
import { ReferenceProblems } from './ReferenceProblems.js';

/** @typedef {import('./ModuleReader.js').ReaderLibrary} ReaderLibrary */
/** @typedef {import('./ReferenceClass.js').ReferenceClass} ReferenceClass */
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
 *   skeleton: ?TypeSourceFile,
 *   classSkeletons?: ReadonlyMap<string, TypeSourceFile>,
 *   builtIns: ReadonlyMap<string, *> }} TypeNamespaceFacts
 * An import source to read: its scheme and name; its module and its skeleton
 * (each `null` if it has none); the skeletons of its built-in
 * classes, by the classes' names (none, by default); and its built-in members,
 * by name, a class as its `BuiltInClass`, and a value which has methods beyond
 * those of its class as its `BuiltInValue`.
 */

/**
 * The reading of one import source into the reference's model, a
 * `ReferenceNamespace`, from its module, its skeleton, or both, and the
 * skeletons of its classes. With both a module and a skeleton, the skeleton
 * declares what is built in, the module defines the rest, and the namespace's
 * doc is the module's. So each member of the source is in just one of them,
 * which we check here, but for what `SkeletonChecker` does. A built-in class is
 * in neither: it has a skeleton of its own, or is noted as having none.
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
    const {
      scheme, name, module, skeleton, classSkeletons = new Map(), builtIns
    } = this.#facts;
    const classes    = this.#readClasses(classSkeletons);
    const ofSkeleton = this.#readFile(skeleton, {
      skeletonOf:           builtIns,
      isBesideModule:       module !== null,
      classes,
      undeclaredClassNames: [...builtIns]
        .filter(([key, member]) =>
          (member instanceof BuiltInClass) && !classSkeletons.has(key))
        .map(([key]) => key)
    });
    const ofModule   = this.#readFile(module, { skeleton: ofSkeleton });

    const source     = `\`${scheme}:${name}\``;

    // With the skeletons of classes, `#readClasses()` has noted it.
    if ((skeleton === null) && (builtIns.size !== 0)
        && (classSkeletons.size === 0)) {
      const names = [...builtIns.keys()].map((key) => `\`${key}\``);

      this.#problems.push(`${source}: A skeleton must declare what is built in`
        + `${(module === null) ? '' : ' beside the module'}: `
        + `${names.join(', ')}.`);
    }

    for (const item of ofModule?.exports ?? []) {
      if (builtIns.has(item.name)) {
        this.#problems.push(`${source}: Cannot export \`${item.name}\` from `
          + 'the module: it is built in.');
      }
    }

    if (this.#problems.length !== 0) {
      throw new ReferenceProblems(this.#problems);
    }

    return /** @type {ReferenceNamespace} */ (ofModule ?? ofSkeleton);
  }

  /**
   * Does a reading, noting any problems.
   *
   * @template T
   * @param {() => T} read Function which does it.
   * @returns {?T} What it gives, or `null` if it has problems.
   */
  #noting(read) {
    try {
      return read();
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

  /**
   * Reads the skeletons of the classes, noting any problems.
   *
   * @param {ReadonlyMap<string, TypeSourceFile>} files The files, by the
   *   classes' names.
   * @returns {Array<ReferenceClass>} The classes which have no problems.
   */
  #readClasses(files) {
    const { scheme, name, skeleton, builtIns } = this.#facts;
    const source = `\`${scheme}:${name}\``;
    const result = [];

    if ((files.size !== 0) && (skeleton === null)) {
      this.#problems.push(`${source}: Cannot have skeletons of classes without `
        + `one of the source, \`${name}.flan\`.`);
    }

    for (const [className, file] of files) {
      const builtInClass = builtIns.get(className);

      if (!(builtInClass instanceof BuiltInClass)) {
        this.#problems.push(`${source}: Cannot have a skeleton of the class `
          + `\`${className}\`: it has no such class.`);
        continue;
      }

      const cls = this.#noting(() => new ModuleReader(
        this.#library, { scheme, name, ...file, builtInClass }).readClass());

      if (cls !== null) {
        result.push(cls);
      }
    }

    return result;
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

    return this.#noting(() => new ModuleReader(
      this.#library, { scheme, name, ...file, ...facts }).read());
  }

  static {
    Object.freeze(this);
  }
}
