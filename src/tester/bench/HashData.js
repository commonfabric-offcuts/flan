/**
 * A hash, as document data: its algorithm's tag and its bytes. (Plain JS has
 * no type for it, as it has `Uint8Array` for `bytes` and `bigint` for
 * integers.)
 */
export class HashData {
  /** @type {string} The tag. */
  #tag;

  /** @type {Uint8Array} The bytes. */
  #bytes;

  /**
   * Constructs an instance.
   *
   * @param {string} tag The tag.
   * @param {Uint8Array} bytes The bytes, at least one.
   */
  constructor(tag, bytes) {
    this.#tag   = tag;
    this.#bytes = bytes;
    Object.freeze(this);
  }

  /** @returns {Uint8Array} The bytes. */
  get bytes() {
    return this.#bytes;
  }

  /** @returns {string} The tag. */
  get tag() {
    return this.#tag;
  }

  static {
    Object.freeze(this);
  }
}
