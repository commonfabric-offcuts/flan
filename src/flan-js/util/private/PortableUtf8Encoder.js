/**
 * UTF-8 encoding of text, generalized to WTF-8 (see `Utf8.encode()`), in
 * plain ECMAScript, a code unit at a time, for any host: the implementation
 * that `Utf8.encode()` uses where the host has no `TextEncoder`, and that
 * `Utf8.encodeInto()` uses everywhere, since for short text a loop here
 * costs less than a call to the host's encoder. The loop follows the
 * encoding procedure of RFC 3629 section 3 (the one-through-four-byte forms
 * by code point range), generalized to unpaired surrogates as WTF-8
 * specifies.
 */
export class PortableUtf8Encoder {
  //
  // Static members
  //

  /**
   * Encodes text, as `Utf8.encode()` does.
   *
   * @param {string} text The text.
   * @returns {Uint8Array} The bytes.
   */
  static encode(text) {
    // Worst case is three bytes per code unit.
    const result  = new Uint8Array(text.length * 3);
    const written = PortableUtf8Encoder.encodeInto(text, result, 0,
      result.length);

    return result.slice(0, written);
  }

  /**
   * Encodes text into part of a byte array, as `Utf8.encodeInto()` does.
   *
   * @param {string} text The text.
   * @param {Uint8Array} target The array to write into.
   * @param {number} start Index in `target` of the first byte to write.
   * @param {number} end Index in `target` just past the last byte which may
   *   be written.
   * @returns {number} How many bytes were written, or `-1` if the encoding
   *   does not fit, in which case some of `[start, end)` may have been
   *   written.
   */
  static encodeInto(text, target, start, end) {
    const length = text.length;
    let   at     = start;

    for (let i = 0; i < length; i++) {
      const unit = text.charCodeAt(i);

      if (unit < 0x80) {
        if (at >= end) {
          return -1;
        }

        target[at++] = unit;
      } else if (unit < 0x800) {
        if ((end - at) < 2) {
          return -1;
        }

        target[at++] = 0xc0 | (unit >>> 6);
        target[at++] = 0x80 | (unit & 0x3f);
      } else if (PortableUtf8Encoder.#isPairAt(text, i)) {
        // A surrogate pair, one code point beyond the Basic Multilingual
        // Plane.
        if ((end - at) < 4) {
          return -1;
        }

        const cp = 0x10000 + ((unit - 0xd800) << 10)
          + (text.charCodeAt(i + 1) - 0xdc00);

        target[at++] = 0xf0 | (cp >>> 18);
        target[at++] = 0x80 | ((cp >>> 12) & 0x3f);
        target[at++] = 0x80 | ((cp >>> 6) & 0x3f);
        target[at++] = 0x80 | (cp & 0x3f);
        i++;
      } else {
        // The rest of the Basic Multilingual Plane, and an unpaired
        // surrogate, which WTF-8 encodes as UTF-8 would a code point of the
        // same value.
        if ((end - at) < 3) {
          return -1;
        }

        target[at++] = 0xe0 | (unit >>> 12);
        target[at++] = 0x80 | ((unit >>> 6) & 0x3f);
        target[at++] = 0x80 | (unit & 0x3f);
      }
    }

    return at - start;
  }

  /**
   * Counts the bytes which text takes as UTF-8, as `Utf8.lengthOf()` does.
   *
   * @param {string} text The text, which is to have no unpaired surrogate.
   * @returns {number} How many bytes.
   */
  static lengthOf(text) {
    const length = text.length;
    let   result = length;

    for (let i = 0; i < length; i++) {
      const unit = text.charCodeAt(i);

      if (unit >= 0x800) {
        // Each half of a surrogate pair is two of the pair's four bytes.
        result += ((unit >= 0xd800) && (unit <= 0xdfff)) ? 1 : 2;
      } else if (unit >= 0x80) {
        result++;
      }
    }

    return result;
  }

  /**
   * Indicates whether text is well-formed UTF-16, that is, has no unpaired
   * surrogate, as `String.prototype.isWellFormed()` does.
   *
   * @param {string} text The text.
   * @returns {boolean} Whether `text` is well-formed.
   */
  static isWellFormed(text) {
    const length = text.length;

    for (let i = 0; i < length; i++) {
      const unit = text.charCodeAt(i);

      if ((unit < 0xd800) || (unit > 0xdfff)) {
        continue;
      } else if (PortableUtf8Encoder.#isPairAt(text, i)) {
        i++;
      } else {
        return false;
      }
    }

    return true;
  }

  /**
   * Indicates whether a surrogate pair starts at the given index: a high
   * surrogate followed by a low one.
   *
   * @param {string} text The text.
   * @param {number} i The index.
   * @returns {boolean} Whether a pair starts there.
   */
  static #isPairAt(text, i) {
    const unit = text.charCodeAt(i);

    if ((unit < 0xd800) || (unit > 0xdbff)) {
      return false;
    }

    // Past the end, `charCodeAt()` is `NaN`, which fails both comparisons.
    const next = text.charCodeAt(i + 1);

    return (next >= 0xdc00) && (next <= 0xdfff);
  }

  static {
    Object.freeze(this);
  }
}
