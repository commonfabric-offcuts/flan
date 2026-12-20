/** An exported constant, as the reference documents it. */
export class ReferenceConst {
  /** @type {string} The name. */
  #name;

  /**
   * @type {?string} What its guard accepts, in the docs' type notation, or
   * `null` if it has no guard.
   */
  #type;

  /** @type {boolean} Whether it may be `void`. */
  #isOptional;

  /** @type {string} The text of its doc comment. */
  #doc;

  /**
   * Constructs an instance.
   *
   * @param {{ name: string, type: ?string, isOptional: boolean,
   *   doc: string }} fields What it is made of (see the fields).
   */
  constructor({ name, type, isOptional, doc }) {
    this.#name       = name;
    this.#type       = type;
    this.#isOptional = isOptional;
    this.#doc        = doc;
    Object.freeze(this);
  }

  /** @returns {string} The text of its doc comment. */
  get doc() {
    return this.#doc;
  }

  /** @returns {boolean} Whether it may be `void`. */
  get isOptional() {
    return this.#isOptional;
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
