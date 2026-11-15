/**
 * The byte digits the diff tool's generators write: hex and base64url, as
 * FVAL1's `blob` and hash syntax takes them. Runtime-neutral.
 */
export class TextForm {
  //
  // Static members
  //

  /**
   * Writes bytes as base64url digits, without padding.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {string} The digits.
   */
  static base64(bytes) {
    let binary = '';

    for (const b of bytes) {
      binary += String.fromCharCode(b);
    }

    return btoa(binary)
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/, '');
  }

  /**
   * Writes bytes as hex digits.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {string} The digits.
   */
  static hex(bytes) {
    return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  static {
    Object.freeze(this);
  }
}
