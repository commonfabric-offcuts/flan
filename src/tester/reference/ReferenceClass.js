/** @typedef {import('./BuiltInClass.js').BuiltInClass} BuiltInClass */
/**
 * @typedef {import('./ReferenceFunction.js').ReferenceFunction}
 *   ReferenceFunction
 */

/** A built-in class, as the reference documents it. */
export class ReferenceClass {
  /** @type {BuiltInClass} What the implementation has of it. */
  #builtIn;

  /**
   * @type {string} The path of its skeleton's file, relative to the project
   * directory.
   */
  #sourcePath;

  /** @type {string} The text of its skeleton's file, to find a doc in. */
  #sourceText;

  /** @type {string} The text of its doc comment. */
  #doc;

  /**
   * @type {?ReferenceFunction} Its constructor, or `null` if `new` makes no
   * instance of it.
   */
  #construct;

  /**
   * @type {ReadonlyArray<ReferenceFunction>} The methods it defines, in the
   * order of its text, each named as Flan names it (`get length`, `op []`).
   */
  #methods;

  /**
   * Constructs an instance.
   *
   * @param {{ builtIn: BuiltInClass, sourcePath: string, sourceText?: string,
   *   doc: string, construct: ?ReferenceFunction,
   *   methods: Array<ReferenceFunction> }} fields What it is made of (see the
   *   fields); the file's text is empty, by default.
   */
  constructor({
    builtIn, sourcePath, sourceText = '', doc, construct, methods
  }) {
    this.#builtIn    = builtIn;
    this.#sourcePath = sourcePath;
    this.#sourceText = sourceText;
    this.#doc        = doc;
    this.#construct  = construct;
    this.#methods    = Object.freeze([...methods]);
    Object.freeze(this);
  }

  /** @returns {BuiltInClass} What the implementation has of it. */
  get builtIn() {
    return this.#builtIn;
  }

  /** @returns {?ReferenceFunction} Its constructor, or `null`. */
  get construct() {
    return this.#construct;
  }

  /** @returns {string} The text of its doc comment. */
  get doc() {
    return this.#doc;
  }

  /** @returns {ReadonlyArray<ReferenceFunction>} The methods, in order. */
  get methods() {
    return this.#methods;
  }

  /** @returns {string} Its name. */
  get name() {
    return this.#builtIn.name;
  }

  /** @returns {string} The path of its skeleton's file. */
  get sourcePath() {
    return this.#sourcePath;
  }

  /** @returns {string} The text of its skeleton's file. */
  get sourceText() {
    return this.#sourceText;
  }

  static {
    Object.freeze(this);
  }
}
