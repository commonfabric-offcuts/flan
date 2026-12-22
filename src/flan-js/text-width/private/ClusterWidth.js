import { RgiEmoji, UnicodeProperties } from '@this/unicode';

/**
 * The width of one grapheme cluster, by the rules which the skeleton of
 * `String` states, in "The width of a grapheme cluster"
 * (`src/flan-system/skeletons/core/base/String.flan`). The first of the rules
 * which applies decides, and {@link #of} has them in the same order. A class of
 * static methods only.
 *
 * The rules are those of the `string-width` package (Sindre Sorhus, MIT), in
 * version 8.3.0, applied to one cluster and with a result of at most `2`.
 */
export class ClusterWidth {
  //
  // Static members
  //

  /**
   * @type {number} The most code units of a cluster which may be an emoji
   *   without being a recommended one.
   */
  static #MAX_OTHER_EMOJI_LENGTH = 50;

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

    // 1. Nothing visible.
    const firstAt = ClusterWidth.#visibleFrom(cluster, 0);

    if (firstAt === cluster.length) {
      return 0;
    }

    // 2. Emoji.
    if (RgiEmoji.has(cluster) || ClusterWidth.#isOtherEmoji(cluster)) {
      return 2;
    }

    const codePoint = /** @type {number} */ (cluster.codePointAt(firstAt));
    const first     = UnicodeProperties.of(codePoint);
    const restAt    = firstAt + ((codePoint > 0xffff) ? 2 : 1);

    // 3. Hangul jamo.
    if ((first.hangulSyllableType === 'V')
        || (first.hangulSyllableType === 'T')) {
      return (ClusterWidth.#visibleFrom(cluster, restAt) === cluster.length)
        ? 1
        : 2;
    }

    // 4. Any other cluster.
    const isWide =
      (first.eastAsianWidth === 'W') || (first.eastAsianWidth === 'F');

    return (isWide || ClusterWidth.#hasSpacingFrom(cluster, restAt)) ? 2 : 1;
  }

  /**
   * Indicates whether a cluster has, from an index on, a character which takes
   * a column of its own after another: a spacing mark, or one of the Halfwidth
   * and Fullwidth Forms (such as a halfwidth voiced sound mark).
   *
   * @param {string} cluster The cluster.
   * @param {number} start The index.
   * @returns {boolean} `true` iff it does.
   */
  static #hasSpacingFrom(cluster, start) {
    for (let at = start; at < cluster.length; /*at*/) {
      const codePoint = /** @type {number} */ (cluster.codePointAt(at));

      if (((codePoint >= 0xff00) && (codePoint <= 0xffef))
          || (UnicodeProperties.of(codePoint).generalCategory === 'Mc')) {
        return true;
      }

      at += (codePoint > 0xffff) ? 2 : 1;
    }

    return false;
  }

  /**
   * Indicates whether a cluster which is not a recommended emoji is one all the
   * same: a keycap without its variation selector, or two or more pictographs
   * with a zero-width joiner.
   *
   * @param {string} cluster The cluster.
   * @returns {boolean} `true` iff it is.
   */
  static #isOtherEmoji(cluster) {
    if ((cluster.length === 1)
        || (cluster.length > ClusterWidth.#MAX_OTHER_EMOJI_LENGTH)) {
      return false;
    } else if (!cluster.includes('\u200d')) {
      return ClusterWidth.#BARE_KEYCAP.test(cluster);
    }

    let pictographs = 0;

    for (const char of cluster) {
      const codePoint = /** @type {number} */ (char.codePointAt(0));

      if (UnicodeProperties.of(codePoint).isExtendedPictographic) {
        pictographs++;
      }
    }

    return (pictographs >= 2);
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
      case 'Cf':
      case 'Cs':
      case 'Me':
      case 'Mn': {
        return false;
      }

      default: {
        return true;
      }
    }
  }

  /**
   * Finds the first visible character of a cluster, from an index on.
   *
   * @param {string} cluster The cluster.
   * @param {number} start The index.
   * @returns {number} The character's index, or the cluster's length if there
   *   is none.
   */
  static #visibleFrom(cluster, start) {
    let at = start;

    while (at < cluster.length) {
      const codePoint = /** @type {number} */ (cluster.codePointAt(at));

      if (ClusterWidth.#isVisible(UnicodeProperties.of(codePoint))) {
        break;
      }

      at += (codePoint > 0xffff) ? 2 : 1;
    }

    return at;
  }

  static {
    Object.freeze(this);
  }
}
