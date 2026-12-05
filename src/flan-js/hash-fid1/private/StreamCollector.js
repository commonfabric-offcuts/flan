/**
 * Destination for a `ByteSink` which keeps the byte stream itself rather
 * than hashing it, for `Fid1.streamOf()`: the one place the whole stream of
 * a value is built, so that it can be checked against the format's examples
 * and fixtures. It has the shape `ByteSink` takes (that of `Sha256`'s
 * `create()` and `digest()`), its "digest" being the stream. An instance
 * is a collector made by {@link StreamCollector.create}; it is stateful,
 * holding the pieces so far.
 */
export class StreamCollector {
  /** @type {Array<Uint8Array>} Copies of the pieces so far, in order. */
  #pieces = [];

  /** @type {number} The total length of the pieces. */
  #length = 0;

  //
  // Instance members
  //

  /**
   * Takes a piece of the stream, keeping a copy of it (since a `ByteSink`
   * reuses its buffer).
   *
   * @param {Uint8Array} bytes The piece.
   * @returns {StreamCollector} `this`, as `update()` returns.
   */
  update(bytes) {
    this.#pieces.push(bytes.slice());
    this.#length += bytes.length;

    return this;
  }

  /**
   * Gets the stream: the pieces, joined.
   *
   * @returns {Uint8Array} The stream.
   */
  digest() {
    const result = new Uint8Array(this.#length);
    let   at     = 0;

    for (const piece of this.#pieces) {
      result.set(piece, at);
      at += piece.length;
    }

    return result;
  }


  //
  // Static members
  //

  /**
   * Makes a collector.
   *
   * @returns {StreamCollector} The collector.
   */
  static create() {
    return new StreamCollector();
  }

  /**
   * Gets a stream which arrives whole: a copy of it.
   *
   * @param {Uint8Array} bytes The stream.
   * @returns {Uint8Array} A copy.
   */
  static digest(bytes) {
    return bytes.slice();
  }

  static {
    Object.freeze(this);
  }
}
