import { FabrivalArgumentError, FabrivalSyntaxError } from '@this/error';

import { Utf8Problem } from '#x/Utf8Problem';


/**
 * UTF-8 decoding, strict: exactly the well-formed byte sequences of the
 * Unicode Standard (no overlong forms, no surrogate code points, nothing
 * past `U+10FFFF`, no truncated sequences, no stray continuation bytes). An
 * invalid sequence is an error, never a replacement character. This is the
 * byte-level rule of the language manual's "Text encoding" section.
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
   * @throws {FabrivalSyntaxError} Thrown if `bytes` is not well-formed
   *   UTF-8.
   */
  static decode(bytes, path = null) {
    const result = Utf8.#scan(bytes, true);

    if (result instanceof Utf8Problem) {
      throw FabrivalSyntaxError.invalidUtf8(result.offset, {
        path, line: result.line, column: result.column
      });
    }

    return result;
  }

  /**
   * Finds the first invalid UTF-8 sequence in bytes, if any.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {?Utf8Problem} The problem, or `null` if the bytes are
   *   well-formed.
   */
  static problemOf(bytes) {
    const result = Utf8.#scan(bytes, false);

    return (result instanceof Utf8Problem) ? result : null;
  }

  /**
   * Scans bytes as UTF-8, decoding as it goes if asked, and stops at the
   * first invalid sequence.
   *
   * @param {Uint8Array} bytes The bytes.
   * @param {boolean} wantText Whether to produce the decoded text.
   * @returns {string|Utf8Problem} The text (`''` when not wanted), or the
   *   problem.
   */
  static #scan(bytes, wantText) {
    if (!(bytes instanceof Uint8Array)) {
      throw FabrivalArgumentError.mustBe('bytes', 'Uint8Array');
    }

    const parts  = [];
    let   chunk  = [];
    let   line   = 1;
    let   column = 1;
    let   at     = 0;

    const flush = () => {
      if (chunk.length !== 0) {
        parts.push(String.fromCodePoint(...chunk));
        chunk = [];
      }
    };

    while (at < bytes.length) {
      const length = Utf8.#sequenceLength(bytes, at);

      if (length === 0) {
        return new Utf8Problem(at, line, column);
      }

      const codePoint = Utf8.#codePointAt(bytes, at, length);

      if (wantText) {
        chunk.push(codePoint);
        if (chunk.length >= Utf8.#CHUNK_SIZE) {
          flush();
        }
      }

      if (codePoint === 0x0a) {
        line++;
        column = 1;
      } else {
        column++;
      }

      at += length;
    }

    flush();
    return parts.join('');
  }

  /**
   * Gets the length of the well-formed UTF-8 sequence starting at a byte
   * offset, or `0` if no well-formed sequence starts there (including when
   * the bytes end too soon).
   *
   * @param {Uint8Array} bytes The bytes.
   * @param {number} at The offset.
   * @returns {number} The sequence length, `1` through `4`, or `0`.
   */
  static #sequenceLength(bytes, at) {
    const lead = bytes[at];
    const inRange = (offset, low, high) => {
      const b = bytes[at + offset];
      return (b !== undefined) && (b >= low) && (b <= high);
    };
    const continuation = (offset) => inRange(offset, 0x80, 0xbf);

    if (lead <= 0x7f) {
      return 1;
    } else if ((lead >= 0xc2) && (lead <= 0xdf)) {
      return continuation(1) ? 2 : 0;
    } else if (lead === 0xe0) {
      return (inRange(1, 0xa0, 0xbf) && continuation(2)) ? 3 : 0;
    } else if (((lead >= 0xe1) && (lead <= 0xec))
        || (lead === 0xee) || (lead === 0xef)) {
      return (continuation(1) && continuation(2)) ? 3 : 0;
    } else if (lead === 0xed) {
      return (inRange(1, 0x80, 0x9f) && continuation(2)) ? 3 : 0;
    } else if (lead === 0xf0) {
      const ok = inRange(1, 0x90, 0xbf) && continuation(2) && continuation(3);
      return ok ? 4 : 0;
    } else if ((lead >= 0xf1) && (lead <= 0xf3)) {
      return (continuation(1) && continuation(2) && continuation(3)) ? 4 : 0;
    } else if (lead === 0xf4) {
      const ok = inRange(1, 0x80, 0x8f) && continuation(2) && continuation(3);
      return ok ? 4 : 0;
    }

    return 0;
  }

  /**
   * Gets the code point of a well-formed sequence.
   *
   * @param {Uint8Array} bytes The bytes.
   * @param {number} at The offset of the sequence.
   * @param {number} length Its length, from {@link #sequenceLength}.
   * @returns {number} The code point.
   */
  static #codePointAt(bytes, at, length) {
    const lead = bytes[at];

    switch (length) {
      case 1: return lead;
      case 2: return ((lead & 0x1f) << 6) | (bytes[at + 1] & 0x3f);
      case 3: return ((lead & 0x0f) << 12) | ((bytes[at + 1] & 0x3f) << 6)
        | (bytes[at + 2] & 0x3f);
      default: return ((lead & 0x07) << 18) | ((bytes[at + 1] & 0x3f) << 12)
        | ((bytes[at + 2] & 0x3f) << 6) | (bytes[at + 3] & 0x3f);
    }
  }

  /**
   * @type {number} How many code points to decode before joining them into
   * a string, which keeps `String.fromCodePoint()` argument lists bounded.
   */
  static #CHUNK_SIZE = 4096;

  static {
    Object.freeze(this);
  }
}
