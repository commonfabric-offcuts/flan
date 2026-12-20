/** An argument of a function, as the reference documents it. */
export class ReferenceArg {
  /** @type {?string} The name, or `null` for a placeholder. */
  #name;

  /** @type {string} The kind, as an `Arg` node's `argKind` gives it. */
  #kind;

  /** @type {?string} The keyword, or `null` if it has none. */
  #key;

  /**
   * @type {?string} What its guard accepts, in the docs' type notation, or
   * `null` if it has no guard.
   */
  #type;

  /** @type {?string} The text of its doc, or `null` for a placeholder. */
  #doc;

  /**
   * Constructs an instance.
   *
   * @param {{ name: ?string, kind: string, key: ?string, type: ?string,
   *   doc: ?string }} fields What it is made of (see the fields).
   */
  constructor({ name, kind, key, type, doc }) {
    this.#name = name;
    this.#kind = kind;
    this.#key  = key;
    this.#type = type;
    this.#doc  = doc;
    Object.freeze(this);
  }

  /** @returns {?string} The text of its doc, or `null`. */
  get doc() {
    return this.#doc;
  }

  /** @returns {boolean} Whether a call may leave it out. */
  get isOptional() {
    return (this.#kind === 'opt') || (this.#kind === 'optKeyword');
  }

  /** @returns {?string} The keyword, or `null`. */
  get key() {
    return this.#key;
  }

  /** @returns {string} The kind. */
  get kind() {
    return this.#kind;
  }

  /** @returns {?string} The name, or `null`. */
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
