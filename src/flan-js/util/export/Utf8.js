import { FlanArgError, FlanSyntaxError } from '@this/error';

import { HostUtf8Encoder } from '#p/HostUtf8Encoder';
import { PortableUtf8Encoder } from '#p/PortableUtf8Encoder';
import { LineTally } from '#x/LineTally';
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
   * @type {typeof HostUtf8Encoder|typeof PortableUtf8Encoder} The encoder
   * {@link Utf8.encode} uses: the host's where it is available.
   */
  static #ENCODER =
    HostUtf8Encoder.isAvailable ? HostUtf8Encoder : PortableUtf8Encoder;

  /**
   * @type {(text: string) => number} Function which {@link Utf8.lengthOf}
   * uses: Node's `Buffer.byteLength()`, which we get as `NodeHasher` of
   * `@this/sha256` gets its module, or the portable one where there is none.
   * On Node 26.15.1, in 2026, a count of 10 to 1000 ASCII characters takes
   * Node's 7 to 15 ns, and the portable one's loop about 0.8 ns a character.
   */
  static #LENGTH_OF =
    globalThis.process?.getBuiltinModule?.('node:buffer')?.Buffer.byteLength
    ?? PortableUtf8Encoder.lengthOf;

  /**
   * Decodes bytes as UTF-8, or throws a syntax error locating the first
   * invalid sequence, by its byte offset, and by the line and column at
   * which it begins, which we count over the text before it only once there
   * is one.
   *
   * @param {Uint8Array} bytes The bytes.
   * @param {?string} [path] The file path or other designation of the
   *   source, for the error's location; `null` if it has none.
   * @returns {string} The decoded text.
   * @throws {Error} Thrown (as a `FlanSyntaxError`) if `bytes` is not
   *   well-formed UTF-8.
   */
  static decode(bytes, path = null) {
    if ((path !== null) && (typeof path !== 'string')) {
      throw FlanArgError.mustBeOneOf('path', ['string', 'null']);
    }

    const decoder = new Utf8Decoder();
    const text    = decoder.finish(bytes);
    const offset  = decoder.problemOffset;

    if (offset !== null) {
      const tally = new LineTally();

      tally.add(text);

      throw FlanSyntaxError.invalidUtf8(
        offset, { path, line: tally.line, column: tally.column });
    }

    return text;
  }

  /**
   * Encodes text as UTF-8, generalized to WTF-8: an unpaired surrogate (a code
   * unit in the range `U+D800` through `U+DFFF` with no partner) is encoded as
   * the three bytes UTF-8 would use for a code point of that value, rather than
   * being replaced or being an error. Text with no unpaired surrogate encodes
   * exactly as UTF-8. This is the encoding the `fid1` hash byte stream requires
   * for strings. The host's `TextEncoder` does the encoding where there is one
   * (`HostUtf8Encoder`), and a loop in plain ECMAScript does it elsewhere
   * (`PortableUtf8Encoder`); both give the same bytes.
   *
   * @param {string} text The text.
   * @returns {Uint8Array} The bytes.
   */
  static encode(text) {
    if (typeof text !== 'string') {
      throw FlanArgError.mustBe('text', 'string');
    }

    return Utf8.#ENCODER.encode(text);
  }

  /**
   * Encodes text as {@link Utf8.encode} does, into part of a byte array the
   * caller has, as long as the bytes fit there. This is a loop over the
   * text's code units (`PortableUtf8Encoder`), which for short text costs
   * less than a call to the host's encoder; it suits text of up to a few
   * dozen code units, such as the strings the `fid1` byte stream holds
   * directly.
   *
   * @param {string} text The text.
   * @param {Uint8Array} target The array to write into.
   * @param {number} start Index in `target` of the first byte to write.
   * @param {number} end Index in `target` just past the last byte which may
   *   be written; at most `target.length`.
   * @returns {number} How many bytes were written, or `-1` if the encoding
   *   does not fit, in which case some of `[start, end)` may have been
   *   written.
   */
  static encodeInto(text, target, start, end) {
    if (typeof text !== 'string') {
      throw FlanArgError.mustBe('text', 'string');
    } else if (!(target instanceof Uint8Array)) {
      throw FlanArgError.mustBe('target', 'Uint8Array');
    }

    return PortableUtf8Encoder.encodeInto(text, target, start, end);
  }

  /**
   * Counts the bytes which text takes as UTF-8, without encoding it. Node's
   * own function counts them under Node, much faster than a loop here can, and
   * `PortableUtf8Encoder` does elsewhere. Both give the same count.
   *
   * @param {string} text The text, which is to have no unpaired surrogate.
   * @returns {number} How many bytes.
   */
  static lengthOf(text) {
    return Utf8.#LENGTH_OF(text);
  }

  /**
   * Finds how much of text, from its start, fits in a number of bytes as UTF-8,
   * without splitting a surrogate pair.
   *
   * @param {string} text The text, which is to have no unpaired surrogate,
   *   except that it may end with the first half of a pair, if what comes
   *   before that does not fit.
   * @param {number} maxBytes How many bytes there is room for.
   * @returns {number} How many code units fit.
   */
  static prefixLengthOf(text, maxBytes) {
    if (Utf8.lengthOf(text) <= maxBytes) {
      return text.length;
    }

    let result = 0;
    let room   = maxBytes;

    // No code unit takes more than three bytes, so a third as many of them as
    // there are bytes left always fit. We take those, count what they really
    // took, and go on with what that leaves, until it is only a few.
    while (room >= 12) {
      const end  = result + Math.floor(room / 3);
      const next = Utf8.#isPairAt(text, end - 1) ? (end - 1) : end;

      room   -= Utf8.lengthOf(text.slice(result, next));
      result  = next;
    }

    for (;;) {
      const next = result + (Utf8.#isPairAt(text, result) ? 2 : 1);

      room -= Utf8.lengthOf(text.slice(result, next));

      if (room < 0) {
        return result;
      }

      result = next;
    }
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

  /**
   * Indicates whether there is a surrogate pair at an index of text.
   *
   * @param {string} text The text.
   * @param {number} at The index, of one of its code units.
   * @returns {boolean} `true` if that one and the next are a pair.
   */
  static #isPairAt(text, at) {
    return /** @type {number} */ (text.codePointAt(at)) > 0xffff;
  }

  static {
    Object.freeze(this);
  }
}
