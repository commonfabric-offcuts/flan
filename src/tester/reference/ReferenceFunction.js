/** @typedef {import('./ReferenceArg.js').ReferenceArg} ReferenceArg */

/** An exported function, as the reference documents it. */
export class ReferenceFunction {
  /** @type {string} The name. */
  #name;

  /** @type {ReadonlyArray<ReferenceArg>} The arguments, in order. */
  #args;

  /**
   * @type {?string} What its result guard accepts, in the docs' type
   * notation (`void` for one which accepts none), or `null` if it has no
   * result guard.
   */
  #resultType;

  /**
   * @type {boolean} Whether its result guard allows `void` beside the type.
   */
  #resultIsOptional;

  /** @type {string} The text of its doc comment, less the section. */
  #doc;

  /** @type {?string} The text of its result's doc, or `null` for none. */
  #resultDoc;

  /**
   * Constructs an instance.
   *
   * @param {{ name: string, args: Array<ReferenceArg>, resultType: ?string,
   *   resultIsOptional: boolean, doc: string, resultDoc: ?string }} fields
   *   What it is made of (see the fields).
   */
  constructor({ name, args, resultType, resultIsOptional, doc, resultDoc }) {
    this.#name             = name;
    this.#args             = Object.freeze([...args]);
    this.#resultType       = resultType;
    this.#resultIsOptional = resultIsOptional;
    this.#doc              = doc;
    this.#resultDoc        = resultDoc;
    Object.freeze(this);
  }

  /** @returns {ReadonlyArray<ReferenceArg>} The arguments, in order. */
  get args() {
    return this.#args;
  }

  /** @returns {string} The text of its doc comment, less the section. */
  get doc() {
    return this.#doc;
  }

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  /** @returns {?string} The text of its result's doc, or `null`. */
  get resultDoc() {
    return this.#resultDoc;
  }

  /** @returns {boolean} Whether its result guard allows `void` too. */
  get resultIsOptional() {
    return this.#resultIsOptional;
  }

  /** @returns {?string} The result's type, or `null`. */
  get resultType() {
    return this.#resultType;
  }

  static {
    Object.freeze(this);
  }
}
