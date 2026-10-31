/**
 * Growable byte buffer which a hash byte stream is written into, with
 * appenders for the stream's primitive encodings.
 */
export class ByteSink {
  /** @type {Array<number>} The bytes so far. */
  #bytes = [];

  /** @returns {Uint8Array} The bytes so far, as a new array. */
  get bytes() {
    return Uint8Array.from(this.#bytes);
  }

  /**
   * Appends one byte.
   *
   * @param {number} b The byte.
   */
  appendByte(b) {
    this.#bytes.push(b);
  }

  /**
   * Appends bytes.
   *
   * @param {Uint8Array} bytes The bytes.
   */
  appendBytes(bytes) {
    for (const b of bytes) {
      this.#bytes.push(b);
    }
  }

  /**
   * Appends a non-negative integer as unsigned LEB128, by the encoding
   * procedure of the DWARF standard (section 7.6, figure "Algorithm to
   * encode an unsigned integer").
   *
   * @param {number} n The integer.
   */
  appendLeb128(n) {
    let rest = n;

    do {
      const low = rest % 128;
      rest = Math.floor(rest / 128);
      this.#bytes.push((rest === 0) ? low : (low | 0x80));
    } while (rest !== 0);
  }

  /**
   * Appends a float as eight big-endian IEEE 754 binary64 bytes, with a
   * NaN of any bit pattern written as the canonical quiet NaN
   * `7ff8000000000000`.
   *
   * @param {number} n The float.
   */
  appendFloat64(n) {
    const view = new DataView(new ArrayBuffer(8));

    if (Number.isNaN(n)) {
      view.setUint32(0, 0x7ff80000);
      view.setUint32(4, 0);
    } else {
      view.setFloat64(0, n);
    }

    for (let i = 0; i < 8; i++) {
      this.#bytes.push(view.getUint8(i));
    }
  }

  static {
    Object.freeze(this);
  }
}
