import { BaseFabricValue } from '#x/data-model/BaseFabricValue';
import { FabricInteger } from '#x/data-model/FabricInteger';


/**
 * A `FabricValue` of type `bytes`: an ordered sequence of bytes. The contents
 * are copied in on construction and copied out by {@link #value}, so an
 * instance is immutable no matter what callers do with the arrays they pass
 * in or get back.
 */
export class FabricBytes extends BaseFabricValue {
  /** @type {Uint8Array} The bytes. Never exposed directly. */
  #bytes;

  /**
   * Constructs an instance.
   *
   * @param {Uint8Array} bytes The bytes, which are copied.
   */
  constructor(bytes) {
    super();

    if (!(bytes instanceof Uint8Array)) {
      throw new TypeError('Bytes value must be a `Uint8Array`.');
    }

    this.#bytes = new Uint8Array(bytes);
    Object.freeze(this);
  }

  /** @returns {number} The length in bytes. */
  get length() {
    return this.#bytes.length;
  }

  /** @returns {number} The length in bytes (same as `length`). */
  get size() {
    return this.#bytes.length;
  }

  /** @returns {Uint8Array} A copy of the bytes. */
  get value() {
    return new Uint8Array(this.#bytes);
  }

  /**
   * Copies some or all of the bytes into the given target array, as an
   * alternative to {@link #value} which avoids allocating a new array. The
   * slice `[sliceStart, sliceEnd)` of this instance's bytes is written to
   * `target` starting at `targetOffset`.
   *
   * @param {Uint8Array} target The array to copy into.
   * @param {number} [targetOffset] Where in `target` to start writing.
   *   Default `0`.
   * @param {number} [sliceStart] Index of the first byte to copy. Default `0`.
   * @param {number} [sliceEnd] Index just past the last byte to copy. Default
   *   is the length of this instance.
   * @returns {number} The number of bytes copied.
   * @throws {TypeError} Thrown if `target` is not a `Uint8Array`.
   * @throws {RangeError} Thrown if the slice or the target range is out of
   *   bounds.
   */
  copyInto(target, targetOffset = 0, sliceStart = 0, sliceEnd = this.#bytes.length) {
    const length = this.#bytes.length;

    if (!(target instanceof Uint8Array)) {
      throw new TypeError('Copy target must be a `Uint8Array`.');
    }

    for (const [name, n] of [['targetOffset', targetOffset], ['sliceStart', sliceStart], ['sliceEnd', sliceEnd]]) {
      if (!Number.isInteger(n) || (n < 0)) {
        throw new RangeError(`\`${name}\` must be a non-negative integer; got ${n}.`);
      }
    }

    if ((sliceStart > sliceEnd) || (sliceEnd > length)) {
      throw new RangeError(`Slice [${sliceStart}, ${sliceEnd}) out of range (length ${length}).`);
    }

    const count = sliceEnd - sliceStart;

    if ((targetOffset + count) > target.length) {
      throw new RangeError(`Copy of ${count} byte(s) at offset ${targetOffset} overruns target (length ${target.length}).`);
    }

    target.set(this.#bytes.subarray(sliceStart, sliceEnd), targetOffset);
    return count;
  }

  /** @override */
  _impl_equals(other) {
    const a = this.#bytes;
    const b = other.#bytes;

    if (a.length !== b.length) {
      return false;
    }

    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) {
        return false;
      }
    }

    return true;
  }

  /** @override */
  get _model_length() {
    return FabricInteger.from(this.#bytes.length);
  }

  /** @override */
  get _model_size() {
    return FabricInteger.from(this.#bytes.length);
  }

  /**
   * Gets the byte at the given index.
   *
   * @param {BaseFabricValue} key The index, an integer.
   * @returns {FabricInteger} The byte, in the range 0 through 255.
   */
  _model_get(key) {
    const index = this._prot_indexFromKey(key, this.#bytes.length);

    return FabricInteger.from(this.#bytes[index]);
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'bytes';

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
