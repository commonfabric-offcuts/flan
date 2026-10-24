/**
 * A `FabricValue` of type `instance`: a type tag paired with a payload, which
 * can be any value. The tag is kept as the full string, version included, so
 * `Donut@2` has the tag `'Donut@2'`.
 */
export class FabricInstance {
  /** @type {string} The type tag. */
  #tag;

  /** @type {*} The payload. */
  #payload;

  /**
   * Constructs an instance.
   *
   * @param {string} tag The type tag.
   * @param {*} payload The payload, any `FabricValue`.
   */
  constructor(tag, payload) {
    if (typeof tag !== 'string') {
      throw new TypeError('Instance tag must be a string.');
    }

    this.#tag     = tag;
    this.#payload = payload;
    Object.freeze(this);
  }

  /** @returns {*} The payload. */
  get payload() {
    return this.#payload;
  }

  /** @returns {string} The type tag. */
  get tag() {
    return this.#tag;
  }

  //
  // Static members
  //

  static {
    Object.freeze(this);
  }
}
