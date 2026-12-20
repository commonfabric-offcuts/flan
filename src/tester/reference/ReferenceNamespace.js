/** @typedef {import('./ReferenceClass.js').ReferenceClass} ReferenceClass */
/** @typedef {import('./ReferenceConst.js').ReferenceConst} ReferenceConst */
/**
 * @typedef {import('./ReferenceFunction.js').ReferenceFunction}
 *   ReferenceFunction
 */
/** @typedef {import('./ReferenceKind.js').ReferenceKind} ReferenceKind */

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
   * @type {ReadonlyArray<ReferenceKind>} The kinds of value among the constants
   * of a skeleton which have methods beyond those of their classes.
   */
  #kinds;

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
   * @type {ReadonlyArray<ReferenceClass>} The built-in classes which have a
   * skeleton, each in a file of its own.
   */
  #classes;

  /**
   * @type {ReadonlyArray<string>} The names of the built-in classes which have
   * none, sorted.
   */
  #undeclaredClassNames;

  /**
   * Constructs an instance.
   *
   * @param {{ scheme: string, name: string, sourcePath: string, doc: string,
   *   exports: Array<ReferenceConst|ReferenceFunction>,
   *   isSkeleton: boolean, kinds?: ReadonlyArray<ReferenceKind>,
   *   skeleton?: ?ReferenceNamespace,
   *   classes?: ReadonlyArray<ReferenceClass>,
   *   undeclaredClassNames?: ReadonlyArray<string> }} fields What it is made
   *   of (see the fields); the classes are a skeleton's, and none by default.
   */
  constructor({
    scheme, name, sourcePath, doc, exports, isSkeleton, kinds = [],
    skeleton = null, classes = [], undeclaredClassNames = []
  }) {
    this.#scheme     = scheme;
    this.#name       = name;
    this.#sourcePath = sourcePath;
    this.#doc        = doc;
    this.#exports    = Object.freeze([...exports]);
    this.#kinds      = Object.freeze([...kinds]);
    this.#isSkeleton = isSkeleton;
    this.#skeleton   = skeleton;
    this.#classes    = Object.freeze([...classes]);

    this.#undeclaredClassNames =
      Object.freeze([...undeclaredClassNames].sort());

    Object.freeze(this);
  }

  /**
   * @returns {ReadonlyArray<ReferenceClass>} The built-in classes of the source
   * which have a skeleton.
   */
  get classes() {
    return this.#skeleton?.classes ?? this.#classes;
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

  /**
   * @returns {ReadonlyArray<ReferenceKind>} The kinds of value among the
   * constants which have methods beyond those of their classes.
   */
  get kinds() {
    return this.#kinds;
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

  /**
   * @returns {ReadonlyArray<string>} The names of the built-in classes of the
   * source which have no skeleton, sorted.
   */
  get undeclaredClassNames() {
    return this.#skeleton?.undeclaredClassNames ?? this.#undeclaredClassNames;
  }

  static {
    Object.freeze(this);
  }
}
