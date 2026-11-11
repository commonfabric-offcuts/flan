import { PortableUtf8Encoder } from '#p/PortableUtf8Encoder';

/**
 * UTF-8 encoding of text, generalized to WTF-8 (see `Utf8.encode()`),
 * through the host's `TextEncoder`, available where
 * {@link HostUtf8Encoder.isAvailable}. {@link HostUtf8Encoder.encode} gives
 * exactly what `PortableUtf8Encoder.encode()` does. `TextEncoder` writes an
 * unpaired surrogate as the replacement character U+FFFD, so text is first
 * checked for one, with `String.prototype.isWellFormed()` where the host
 * has it (ECMAScript 2024) and with `PortableUtf8Encoder.isWellFormed()`
 * where it does not, and text which has one is encoded by
 * `PortableUtf8Encoder`.
 *
 * Based on `labs` `base/text/src/wtf8.ts` (the Common Fabric `labs`
 * project), `encodeWtf8()`: the check, and one call to `TextEncoder` for
 * text which passes it. For text which does not, `labs` has the host encode
 * each well-formed run between unpaired surrogates. Measured here, that
 * saves at most a fifth of the portable loop's time where unpaired
 * surrogates are rare, and takes four times the loop's time where they are
 * dense, so the loop encodes all such text.
 */
export class HostUtf8Encoder {
  //
  // Static members
  //

  /**
   * @type {?{ encode: (text: string) => Uint8Array }} The host's encoder (a
   * `TextEncoder`), or `null` if the host has none.
   */
  static #ENCODER = (typeof globalThis.TextEncoder === 'function')
    ? new globalThis.TextEncoder()
    : null;

  /**
   * @type {(text: string) => boolean} Whether text is well-formed: the
   * host's check, or the portable one where the host has none.
   */
  static #isWellFormed =
    (typeof (/** @type {*} */ (String.prototype)).isWellFormed === 'function')
      ? (text) => (/** @type {*} */ (text)).isWellFormed()
      : PortableUtf8Encoder.isWellFormed;

  /** @returns {boolean} Whether this implementation can be used here. */
  static get isAvailable() {
    return HostUtf8Encoder.#ENCODER !== null;
  }

  /**
   * Encodes text, as `PortableUtf8Encoder.encode()` does.
   *
   * @param {string} text The text.
   * @returns {Uint8Array} The bytes.
   */
  static encode(text) {
    const encoder = HostUtf8Encoder.#ENCODER;

    return ((encoder !== null) && HostUtf8Encoder.#isWellFormed(text))
      ? encoder.encode(text)
      : PortableUtf8Encoder.encode(text);
  }

  static {
    Object.freeze(this);
  }
}
