import { UnicodeProperties } from '#x/UnicodeProperties';

/**
 * The division of a text into grapheme clusters, by the rules of UAX #29 for
 * extended grapheme clusters ("Grapheme Cluster Boundary Rules"), whose names
 * (`GB3` and the rest) the comments here use. An unpaired surrogate is a
 * character like any other. A class of static methods only.
 */
export class GraphemeCluster {
  //
  // Static members
  //

  /**
   * Finds the end of the grapheme cluster which starts at an index of a text.
   * No rule depends on what is before the start of a cluster, so dividing a
   * text is a matter of starting at its start, and then at each end in turn.
   *
   * @param {string} text The text.
   * @param {number} start The index at which the cluster starts, in UTF-16 code
   *   units: that of a character of the text.
   * @returns {number} The index just past the cluster.
   */
  static endAt(text, start) {
    let codePoint = /** @type {number} */ (text.codePointAt(start));
    let at        = start + ((codePoint > 0xffff) ? 2 : 1);
    let before    = UnicodeProperties.of(codePoint);

    // What the cluster so far ends with, for the rules which depend on more
    // than the character before a place: `Linker` and then any number of
    // `Extend`, of `Indic_Conjunct_Break` (GB9c); `Extended_Pictographic` and
    // then any number of `Extend`, or that and then `ZWJ` (GB11); and an odd
    // number of `Regional_Indicator` (GB12, GB13).
    let linker       = (before.indicConjunctBreak === 'Linker');
    let pictograph   = before.isExtendedPictographic;
    let joinedPicto  = false;
    let oddIndicator = (before.graphemeClusterBreak === 'Regional_Indicator');

    while (at < text.length) {
      codePoint = /** @type {number} */ (text.codePointAt(at));

      const after       = UnicodeProperties.of(codePoint);
      const beforeBreak = before.graphemeClusterBreak;
      const afterBreak  = after.graphemeClusterBreak;
      const isIndicator = (afterBreak === 'Regional_Indicator');

      if (GraphemeCluster.#isControl(beforeBreak)
          || GraphemeCluster.#isControl(afterBreak)) {
        // GB3, GB4, GB5.
        if (!((beforeBreak === 'CR') && (afterBreak === 'LF'))) {
          return at;
        }
      } else if (!(
        (afterBreak === 'Extend') || (afterBreak === 'ZWJ')              // GB9.
          || (afterBreak === 'SpacingMark')                             // GB9a.
          || (beforeBreak === 'Prepend')                                // GB9b.
          || (linker && (after.indicConjunctBreak === 'Consonant'))     // GB9c.
          || (joinedPicto && after.isExtendedPictographic)              // GB11.
          || (oddIndicator && isIndicator)                        // GB12, GB13.
          || GraphemeCluster.#isConjoined(beforeBreak, afterBreak))) {
        // GB999.
        return at;
      }

      linker = (after.indicConjunctBreak === 'Linker')
        || (linker && (after.indicConjunctBreak === 'Extend'));
      joinedPicto  = pictograph && (afterBreak === 'ZWJ');
      pictograph   = after.isExtendedPictographic
        || (pictograph && (afterBreak === 'Extend'));
      oddIndicator = isIndicator && !oddIndicator;

      before = after;
      at    += (codePoint > 0xffff) ? 2 : 1;
    }

    return at;
  }

  /**
   * Indicates whether two characters are joined as parts of a Hangul syllable,
   * or as characters which conjoin the same way are (GB6, GB7, GB8).
   *
   * @param {string} before The first one's `Grapheme_Cluster_Break`.
   * @param {string} after The second one's.
   * @returns {boolean} `true` iff they are.
   */
  static #isConjoined(before, after) {
    switch (before) {
      case 'L': {
        return (after === 'L') || (after === 'V') || (after === 'LV')
          || (after === 'LVT');
      }

      case 'LV':
      case 'V': {
        return (after === 'V') || (after === 'T');
      }

      case 'LVT':
      case 'T': {
        return (after === 'T');
      }

      default: {
        return false;
      }
    }
  }

  /**
   * Indicates whether a character is one which GB4 and GB5 are about.
   *
   * @param {string} value Its `Grapheme_Cluster_Break`.
   * @returns {boolean} `true` iff it is.
   */
  static #isControl(value) {
    return (value === 'Control') || (value === 'CR') || (value === 'LF');
  }

  static {
    Object.freeze(this);
  }
}
