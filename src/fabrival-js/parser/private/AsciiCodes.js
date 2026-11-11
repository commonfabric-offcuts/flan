/**
 * The character codes of a slice of ASCII text, as bytes, for a decoder
 * that reads text a character at a time: through the host's `TextEncoder`
 * where there is one (every browser, Node, and Deno have one), which makes
 * them several times faster than reading each with `charCodeAt()`, and
 * through `charCodeAt()` otherwise. Each code of ASCII text is its UTF-8
 * byte, so the two give the same codes.
 */
export class AsciiCodes {
  //
  // Static members
  //

  /** @type {number} The longest slice {@link #of} takes. */
  static SLICE_LENGTH = 64 * 1024;

  /**
   * @type {?{ encodeInto: function(string, Uint8Array):
   *   { read: number, written: number } }} The host's `TextEncoder`, or
   *   `null` if there is none.
   */
  static #ENCODER = (typeof globalThis.TextEncoder === 'function')
    ? new globalThis.TextEncoder()
    : null;

  /** @type {Uint8Array} The buffer {@link #of} gives the codes in. */
  static #SCRATCH = new Uint8Array(AsciiCodes.SLICE_LENGTH);

  /**
   * Gets the character codes of a slice of ASCII text.
   *
   * @param {string} text The text, every character of the slice ASCII.
   * @param {number} start The index of the slice's first character.
   * @param {number} end The index just past its last, at most
   *   {@link #SLICE_LENGTH} past `start`.
   * @returns {Uint8Array} The codes: a view of a buffer that the next call
   *   reuses.
   */
  static of(text, start, end) {
    const scratch = AsciiCodes.#SCRATCH;
    const encoder = AsciiCodes.#ENCODER;

    if (encoder !== null) {
      const { written } = encoder.encodeInto(text.slice(start, end), scratch);

      return scratch.subarray(0, written);
    }

    for (let i = start; i < end; i++) {
      scratch[i - start] = text.charCodeAt(i);
    }

    return scratch.subarray(0, end - start);
  }

  static {
    Object.freeze(this);
  }
}
