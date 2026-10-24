/**
 * A `FabricValue` of type `hash`: an algorithm tag paired with a payload of
 * bytes.
 */
export class FabricHash {
  /** @type {string} The algorithm tag. */
  #tag;

  /** @type {Uint8Array} The payload. */
  #bytes;

  /**
   * Constructs an instance.
   *
   * @param {string} tag The algorithm tag.
   * @param {Uint8Array} bytes The payload, which must be non-empty. The
   *   instance keeps a reference to the array, so callers must not alter it.
   */
  constructor(tag, bytes) {
    if (typeof tag !== 'string') {
      throw new TypeError('Hash tag must be a string.');
    } else if (!(bytes instanceof Uint8Array)) {
      throw new TypeError('Hash payload must be a `Uint8Array`.');
    } else if (bytes.length === 0) {
      throw new TypeError('Hash payload must be non-empty.');
    }

    this.#tag   = tag;
    this.#bytes = bytes;
    Object.freeze(this);
  }

  /** @returns {Uint8Array} The payload. */
  get bytes() {
    return this.#bytes;
  }

  /** @returns {string} The algorithm tag. */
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
