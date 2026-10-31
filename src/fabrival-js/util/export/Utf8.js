import { FabrivalArgumentError } from '@this/error';

import { Utf8Decoder } from '#x/Utf8Decoder';
import { Utf8Problem } from '#x/Utf8Problem';

/**
 * UTF-8 as a whole: decoding of a complete byte sequence, by the strict rule
 * of {@link Utf8Decoder} (which decodes incrementally), and encoding of text.
 */
export class Utf8 {
  //
  // Static members
  //

  /**
   * Decodes bytes as UTF-8, or throws a syntax error locating the first
   * invalid sequence.
   *
   * @param {Uint8Array} bytes The bytes.
   * @param {?string} [path] The file path or other designation of the
   *   source, for the error's location; `null` if it has none.
   * @returns {string} The decoded text.
   * @throws {Error} Thrown (as a `FabrivalSyntaxError`) if `bytes` is not
   *   well-formed UTF-8.
   */
  static decode(bytes, path = null) {
    const decoder = new Utf8Decoder(path);

    return decoder.decode(bytes) + decoder.finish();
  }

  /**
   * Encodes text as UTF-8, generalized to WTF-8: an unpaired surrogate (a
   * code unit in the range `U+D800` through `U+DFFF` with no partner) is
   * encoded as the three bytes UTF-8 would use for a code point of that
   * value, rather than being replaced or rejected. Text with no unpaired
   * surrogate encodes exactly as UTF-8. This is the encoding the `fid1`
   * hash byte stream requires for strings. Based on the encoding procedure
   * of RFC 3629 section 3 (the one-through-four-byte forms by code point
   * range), generalized to unpaired surrogates as WTF-8 specifies.
   *
   * @param {string} text The text.
   * @returns {Uint8Array} The bytes.
   */
  static encode(text) {
    if (typeof text !== 'string') {
      throw FabrivalArgumentError.mustBe('text', 'string');
    }

    // Worst case is three bytes per code unit.
    const result = new Uint8Array(text.length * 3);
    let   at     = 0;

    for (const char of text) {
      // `char` is one code point: one code unit, or a surrogate pair.
      const cp = (char.length === 1)
        ? char.charCodeAt(0)
        : 0x10000 + ((char.charCodeAt(0) - 0xd800) << 10)
          + (char.charCodeAt(1) - 0xdc00);

      if (cp <= 0x7f) {
        result[at++] = cp;
      } else if (cp <= 0x7ff) {
        result[at++] = 0xc0 | (cp >>> 6);
        result[at++] = 0x80 | (cp & 0x3f);
      } else if (cp <= 0xffff) {
        result[at++] = 0xe0 | (cp >>> 12);
        result[at++] = 0x80 | ((cp >>> 6) & 0x3f);
        result[at++] = 0x80 | (cp & 0x3f);
      } else {
        result[at++] = 0xf0 | (cp >>> 18);
        result[at++] = 0x80 | ((cp >>> 12) & 0x3f);
        result[at++] = 0x80 | ((cp >>> 6) & 0x3f);
        result[at++] = 0x80 | (cp & 0x3f);
      }
    }

    return result.slice(0, at);
  }

  /**
   * Finds the first invalid UTF-8 sequence in bytes, if any.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {?Utf8Problem} The problem, or `null` if the bytes are
   *   well-formed.
   */
  static problemOf(bytes) {
    return Utf8Decoder.problemOf(bytes);
  }

  static {
    Object.freeze(this);
  }
}
