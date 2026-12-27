/** An exported constant, as the reference documents it. */
export class ReferenceConst {
  /** @type {string} The name. */
  #name;

  /**
   * @type {?string} What its guard accepts, in the docs' type notation, or
   * `null` if it has no guard.
   */
  #type;

  /** @type {string} The text of its doc comment. */
  #doc;

  /**
   * @type {boolean} Whether its name is in the universal prelude, as another
   * value's, so that a program which imports it must bind it to another name.
   */
  #isInPrelude;

  /**
   * Constructs an instance.
   *
   * @param {{ name: string, type: ?string, doc: string,
   *   isInPrelude?: boolean }} fields What it is made of (see the fields); its
   *   name is not in the prelude, by default.
   */
  constructor({ name, type, doc, isInPrelude = false }) {
    this.#name        = name;
    this.#type        = type;
    this.#doc         = doc;
    this.#isInPrelude = isInPrelude;
    Object.freeze(this);
  }

  /** @returns {string} The text of its doc comment. */
  get doc() {
    return this.#doc;
  }

  /** @returns {boolean} Whether its name is in the universal prelude. */
  get isInPrelude() {
    return this.#isInPrelude;
  }

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  /** @returns {?string} The type, or `null`. */
  get type() {
    return this.#type;
  }

  static {
    Object.freeze(this);
  }
}
