/** @typedef {import('./ReferenceConst.js').ReferenceConst} ReferenceConst */
/**
 * @typedef {import('./ReferenceFunction.js').ReferenceFunction}
 *   ReferenceFunction
 */

/**
 * A namespace, an import source which a system Flan module gives its
 * members, or a skeleton declares them, or each of the two some of them, as the
 * reference documents it. This and what it holds are the reference's content,
 * with nothing of how a page lays it out.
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
   * @type {?ReferenceNamespace} What the skeleton beside the module declares,
   * the source's built-in members; or `null` if there is no such skeleton. Its
   * doc is empty, since this one's is the namespace's.
   */
  #skeleton;

  /**
   * Constructs an instance.
   *
   * @param {{ scheme: string, name: string, sourcePath: string, doc: string,
   *   exports: Array<ReferenceConst|ReferenceFunction>,
   *   builtInNames: ReadonlyArray<string>, isSkeleton: boolean,
   *   skeleton?: ?ReferenceNamespace }} fields What it is made of (see the
   *   fields).
   */
  constructor({
    scheme, name, sourcePath, doc, exports, builtInNames, isSkeleton,
    skeleton = null
  }) {
    this.#scheme       = scheme;
    this.#name         = name;
    this.#sourcePath   = sourcePath;
    this.#doc          = doc;
    this.#exports      = Object.freeze([...exports]);
    this.#builtInNames = Object.freeze([...builtInNames].sort());
    this.#isSkeleton   = isSkeleton;
    this.#skeleton     = skeleton;
    Object.freeze(this);
  }

  /** @returns {ReadonlyArray<string>} The built-in members' names, sorted. */
  get builtInNames() {
    return this.#builtInNames;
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

  /**
   * @returns {ReadonlyArray<ReferenceNamespace>} This, and then what the
   * skeleton beside the module declares, if there is one. The namespace's
   * exports are those of both.
   */
  get parts() {
    return (this.#skeleton === null) ? [this] : [this, this.#skeleton];
  }

  /** @returns {string} The scheme. */
  get scheme() {
    return this.#scheme;
  }

  /**
   * @returns {?ReferenceNamespace} What the skeleton beside the module
   * declares, or `null` if there is none.
   */
  get skeleton() {
    return this.#skeleton;
  }

  /** @returns {string} The source, as an import writes it. */
  get source() {
    return `${this.#scheme}:${this.#name}`;
  }

  /** @returns {string} The path of the module's file. */
  get sourcePath() {
    return this.#sourcePath;
  }

  static {
    Object.freeze(this);
  }
}
