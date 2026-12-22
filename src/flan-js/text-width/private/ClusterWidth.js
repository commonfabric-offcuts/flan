import { RgiEmoji, UnicodeProperties } from '@this/unicode';

/**
 * The width of one grapheme cluster, as `ClusterWalker` divides a text into
 * them, by the rules which the skeleton of `String` states, in "The width of a
 * grapheme cluster" (`src/flan-system/skeletons/core/base/String.flan`). A
 * class of static methods only.
 *
 * The rules are based on those of the `string-width` package (Sindre Sorhus,
 * MIT).
 */
export class ClusterWidth {
  //
  // Static members
  //

  /** @type {RegExp} Matches a keycap which lacks its variation selector. */
  static #BARE_KEYCAP = /^[0-9#*]\u20e3$/;

  /**
   * Gets the width of a cluster.
   *
   * The control character `SUB` (`0x1a`), always a cluster of its own, takes
   * one column, as xterm displays it in its default VT420 identity (`DFT_DECID`
   * in xterm's `ptyx.h`): as the error character U+2426 (`CASE_SUB` in xterm's
   * `charproc.c`), which GNOME VTE also displays, and which Alacritty and
   * WezTerm do not. The sources are listed in this package's `README.md`, under
   * "References".
   *
   * @param {string} cluster The cluster, which is not empty.
   * @returns {number} The width in columns, `0`, `1`, or `2`.
   */
  static of(cluster) {
    if (cluster === '\x1a') {
      return 1;
    }

    // The width by the visible characters alone: none, if there are none; two,
    // if one is wide, or attaches to one before it; and otherwise one.
    let width       = 0;
    let jamo        = 0;
    let pictographs = 0;

    for (let at = 0; at < cluster.length; /*at*/) {
      const codePoint = /** @type {number} */ (cluster.codePointAt(at));
      const props     = UnicodeProperties.of(codePoint);

      if (ClusterWidth.#isVisible(props)) {
        const isDouble = ClusterWidth.#isWide(props)
          || ((width !== 0) && ClusterWidth.#isAttached(props));

        width = isDouble ? 2 : Math.max(width, 1);
      }

      if (ClusterWidth.#isJamo(props)) {
        jamo++;
      }

      if (props.isExtendedPictographic) {
        pictographs++;
      }

      at += (codePoint > 0xffff) ? 2 : 1;
    }

    if (width !== 1) {
      return width;
    }

    // A narrow cluster is still double if it is a syllable or an emoji.
    const isDouble = (jamo >= 2) || (pictographs >= 2)
      || RgiEmoji.has(cluster) || ClusterWidth.#BARE_KEYCAP.test(cluster);

    return isDouble ? 2 : 1;
  }

  /**
   * Indicates whether a character attaches to the one before it.
   *
   * @param {UnicodeProperties} props The character's properties.
   * @returns {boolean} `true` iff it does.
   */
  static #isAttached(props) {
    const value = props.graphemeClusterBreak;

    return (value === 'Extend') || (value === 'SpacingMark');
  }

  /**
   * Indicates whether a character is a Hangul jamo, a filler included.
   *
   * @param {UnicodeProperties} props The character's properties.
   * @returns {boolean} `true` iff it is.
   */
  static #isJamo(props) {
    const value = props.hangulSyllableType;

    return (value === 'L') || (value === 'V') || (value === 'T');
  }

  /**
   * Indicates whether a character is visible.
   *
   * @param {UnicodeProperties} props The character's properties.
   * @returns {boolean} `true` iff it is.
   */
  static #isVisible(props) {
    if (props.isDefaultIgnorable) {
      return false;
    }

    switch (props.generalCategory) {
      case 'Cc':
      case 'Cs':
      case 'Me':
      case 'Mn': {
        return false;
      }

      case 'Cf': {
        return props.isPrependedConcatenationMark;
      }

      default: {
        return true;
      }
    }
  }

  /**
   * Indicates whether a character is East Asian wide or fullwidth.
   *
   * @param {UnicodeProperties} props The character's properties.
   * @returns {boolean} `true` iff it is.
   */
  static #isWide(props) {
    return (props.eastAsianWidth === 'W') || (props.eastAsianWidth === 'F');
  }

  static {
    Object.freeze(this);
  }
}
