import { RGI_EMOJI } from '#generated/data';
import { UnicodeProperties } from '#x/UnicodeProperties';

/**
 * The emoji which Unicode recommends for general interchange, the strings with
 * the property `RGI_Emoji` (UTS #51): single characters, and sequences (with a
 * variation selector, keycaps, flags, and those joined or modified). A class of
 * static methods only.
 */
export class RgiEmoji {
  //
  // Static members
  //

  /** @type {Set<string>} The emoji. */
  static #ALL = new Set(RGI_EMOJI.split(' '));

  /**
   * Indicates whether a string is one of them, as a whole.
   *
   * @param {string} text The string, which is not empty.
   * @returns {boolean} `true` iff it is.
   */
  static has(text) {
    // Each one begins with an `Emoji`, which few characters are, and the test
    // for that takes less time than looking a string up.
    const first = /** @type {number} */ (text.codePointAt(0));

    return UnicodeProperties.of(first).isEmoji && RgiEmoji.#ALL.has(text);
  }

  static {
    Object.freeze(this);
  }
}
