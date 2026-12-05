/**
 * One property of the record payload that a standard instance tag requires
 * (see `StandardInstanceTag`): its key, the type of its value, and
 * whether it may be absent or empty. Instances are frozen.
 */
export class StandardInstanceField {
  /** @type {string} The key. */
  #key;

  /** @type {string} The type of the value: `string` or `blob`. */
  #typeName;

  /** @type {boolean} Whether the property may be absent. */
  #opt;

  /** @type {boolean} Whether a `string` value must be non-empty. */
  #nonEmpty;

  /**
   * Constructs an instance.
   *
   * @param {string} key The key.
   * @param {string} typeName The type of the value: `string` or `blob`.
   * @param {{ opt?: boolean, nonEmpty?: boolean }} [options] Whether the
   *   property may be absent, and whether a `string` value must be non-empty;
   *   neither, by default.
   */
  constructor(key, typeName, { opt = false, nonEmpty = false } = {}) {
    this.#key      = key;
    this.#typeName = typeName;
    this.#opt      = opt;
    this.#nonEmpty = nonEmpty;
    Object.freeze(this);
  }

  /** @returns {string} The key. */
  get key() {
    return this.#key;
  }

  /** @returns {boolean} Whether a `string` value must be non-empty. */
  get nonEmpty() {
    return this.#nonEmpty;
  }

  /** @returns {boolean} Whether the property may be absent. */
  get opt() {
    return this.#opt;
  }

  /** @returns {string} The type of the value: `string` or `blob`. */
  get typeName() {
    return this.#typeName;
  }

  static {
    Object.freeze(this);
  }
}
