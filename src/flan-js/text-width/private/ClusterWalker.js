import { GraphemeCluster, UnicodeProperties } from '@this/unicode';

/**
 * A walk over the grapheme clusters of a text, as display width takes them:
 * those of UAX #29, except that a skin tone modifier which modifies nothing
 * starts a cluster of its own, since it is drawn as a swatch by itself
 * (UTS #51, "Diversity"). UAX #29 has it in the cluster of the character before
 * it, whatever that is.
 */
export class ClusterWalker {
  /** @type {string} The text. */
  #text;

  /** @type {number} The index of the start of the next cluster. */
  #at = 0;

  /**
   * @type {number} The index of the end of the cluster of UAX #29 which
   *   {@link #at} is in, or `#at` itself if that starts one.
   */
  #end = 0;

  /**
   * Constructs an instance.
   *
   * @param {string} text The text.
   */
  constructor(text) {
    this.#text = text;
  }

  /**
   * Gets the next cluster, and moves past it.
   *
   * @returns {?string} The cluster, or `null` if there are no more.
   */
  next() {
    const start = this.#at;

    if (start === this.#text.length) {
      return null;
    } else if (start === this.#end) {
      this.#end = GraphemeCluster.endAt(this.#text, start);
    }

    this.#at = this.#swatchElseEnd();

    return this.#text.slice(start, this.#at);
  }

  /**
   * Finds the first skin tone modifier which modifies nothing, after the
   * character at {@link #at} and within the same cluster of UAX #29. What it
   * can modify is an `Emoji_Modifier_Base`, directly before it or with just an
   * emoji presentation selector between the two.
   *
   * @returns {number} Its index, or {@link #end} if there is none.
   */
  #swatchElseEnd() {
    const text = this.#text;
    const end  = this.#end;
    let   at   = this.#at;

    // A modifier is two code units, so this is too short to have a character
    // and then one, as most clusters are.
    if ((end - at) <= 2) {
      return end;
    }

    let isAfterBase     = false;
    let isAfterSelector = false;

    while (at < end) {
      const codePoint = /** @type {number} */ (text.codePointAt(at));
      const props     = UnicodeProperties.of(codePoint);

      if (props.isEmojiModifier && (at !== this.#at)
          && !(isAfterBase || isAfterSelector)) {
        return at;
      }

      isAfterSelector = isAfterBase && (codePoint === 0xfe0f);
      isAfterBase     = props.isEmojiModifierBase;
      at             += (codePoint > 0xffff) ? 2 : 1;
    }

    return end;
  }

  static {
    Object.freeze(this);
  }
}
