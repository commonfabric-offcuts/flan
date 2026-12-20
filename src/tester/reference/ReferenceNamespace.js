/** @typedef {import('./ReferenceClass.js').ReferenceClass} ReferenceClass */
/** @typedef {import('./ReferenceConst.js').ReferenceConst} ReferenceConst */
/**
 * @typedef {import('./ReferenceFunction.js').ReferenceFunction}
 *   ReferenceFunction
 */

/**
 * A namespace, an import source which a system Flan module gives its
 * members, or a skeleton declares them, as the reference documents it. This
 * and what it holds are the reference's content, with nothing of how a page
 * lays it out.
 */
export class ReferenceNamespace {
  /** @type {string} The scheme: `core` or `sys`. */
  #scheme;

  /** @type {string} The name, the source's path after the scheme. */
  #name;

  /**
   * @type {string} The path of the module's file, relative to the project
   * directory.
   */
  #sourcePath;

  /** @type {string} The text of the module's doc comment. */
  #doc;

  /**
   * @type {ReadonlyArray<ReferenceConst|ReferenceFunction>} What the module
   * exports, in the order of its text.
   */
  #exports;

  /**
   * @type {ReadonlyArray<string>} The names of the source's built-in members,
   * which the module does not define, sorted.
   */
  #builtInNames;

  /**
   * @type {boolean} Whether the module is a skeleton, so that what it exports
   * is built in, and it just declares it.
   */
  #isSkeleton;

  /**
   * @type {ReadonlyArray<ReferenceClass>} The built-in classes of the source
   * which have a skeleton, each in a file of its own.
   */
  #classes;

  /**
   * @type {ReadonlyArray<string>} The names of its built-in classes which have
   * none, sorted.
   */
  #undeclaredClassNames;

  /**
   * Constructs an instance.
   *
   * @param {{ scheme: string, name: string, sourcePath: string, doc: string,
   *   exports: Array<ReferenceConst|ReferenceFunction>,
   *   builtInNames: ReadonlyArray<string>, isSkeleton: boolean,
   *   classes?: ReadonlyArray<ReferenceClass>,
   *   undeclaredClassNames?: ReadonlyArray<string> }} fields What it is made
   *   of (see the fields); no classes, by default.
   */
  constructor({
    scheme, name, sourcePath, doc, exports, builtInNames, isSkeleton,
    classes = [], undeclaredClassNames = []
  }) {
    this.#scheme       = scheme;
    this.#name         = name;
    this.#sourcePath   = sourcePath;
    this.#doc          = doc;
    this.#exports      = Object.freeze([...exports]);
    this.#builtInNames = Object.freeze([...builtInNames].sort());
    this.#isSkeleton   = isSkeleton;
    this.#classes      = Object.freeze([...classes]);

    this.#undeclaredClassNames =
      Object.freeze([...undeclaredClassNames].sort());

    Object.freeze(this);
  }

  /** @returns {ReadonlyArray<string>} The built-in members' names, sorted. */
  get builtInNames() {
    return this.#builtInNames;
  }

  /** @returns {ReadonlyArray<ReferenceClass>} The classes with a skeleton. */
  get classes() {
    return this.#classes;
  }

  /** @returns {string} The text of the module's doc comment. */
  get doc() {
    return this.#doc;
  }

  /**
   * @returns {ReadonlyArray<ReferenceConst|ReferenceFunction>} What the
   * module exports, in order.
   */
  get exports() {
    return this.#exports;
  }

  /** @returns {boolean} Whether the module is a skeleton. */
  get isSkeleton() {
    return this.#isSkeleton;
  }

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  /** @returns {string} The scheme. */
  get scheme() {
    return this.#scheme;
  }

  /** @returns {string} The source, as an import writes it. */
  get source() {
    return `${this.#scheme}:${this.#name}`;
  }

  /** @returns {string} The path of the module's file. */
  get sourcePath() {
    return this.#sourcePath;
  }

  /**
   * @returns {ReadonlyArray<string>} The names of the classes with no skeleton,
   * sorted.
   */
  get undeclaredClassNames() {
    return this.#undeclaredClassNames;
  }

  static {
    Object.freeze(this);
  }
}
