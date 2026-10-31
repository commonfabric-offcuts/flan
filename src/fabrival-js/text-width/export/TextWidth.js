import stringWidth from 'string-width';

import { FabrivalArgumentError } from '@this/error';

import { TextCell } from '#x/TextCell';

/**
 * Display width of text, as a terminal lays it out: how many columns a
 * string takes, and the cells it takes them in. This is the one place the
 * project measures width; the renderer pads, borders, and wraps by it.
 *
 * The unit is the grapheme cluster (UAX #29, through `Intl.Segmenter`), so
 * a base character with its combining marks, a flag, a keycap, or an emoji
 * ZWJ sequence is one cell. A cell's width comes from `string-width`: `2`
 * for East Asian wide and fullwidth characters (UAX #11) and for emoji
 * presentation (UTS #51), `0` for a cluster with no visible character
 * (combining marks on their own, variation selectors, zero-width joiners
 * and spaces, and control characters, tabs and newlines included), and `1`
 * otherwise, East Asian ambiguous characters counting as narrow. What a
 * particular terminal draws can still differ; this is the implementation's
 * expectation, which the manual's `fvi.md` states.
 */
export class TextWidth {
  //
  // Static members
  //

  /** @type {Intl.Segmenter} The grapheme cluster segmenter. */
  static #SEGMENTER = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

  /**
   * Gets the cells of a text: its grapheme clusters, each with its width.
   *
   * @param {string} text The text.
   * @returns {Array<TextCell>} The cells, in order; empty for the empty
   *   text.
   */
  static cells(text) {
    if (typeof text !== 'string') {
      throw FabrivalArgumentError.mustBe('text', 'string');
    }

    const result = [];

    for (const { segment } of TextWidth.#SEGMENTER.segment(text)) {
      result.push(new TextCell(segment, TextWidth.#widthOfCluster(segment)));
    }

    return result;
  }

  /**
   * Gets the display width of a text, in columns.
   *
   * @param {string} text The text.
   * @returns {number} The width.
   */
  static of(text) {
    let width = 0;

    for (const cell of TextWidth.cells(text)) {
      width += cell.width;
    }

    return width;
  }

  /**
   * Gets the width of one grapheme cluster, clamped to the three widths a
   * cell may have.
   *
   * @param {string} cluster The cluster.
   * @returns {number} The width, `0`, `1`, or `2`.
   */
  static #widthOfCluster(cluster) {
    const width = stringWidth(cluster, { countAnsiEscapeCodes: true });

    return Math.min(Math.max(width, 0), 2);
  }

  static {
    Object.freeze(this);
  }
}
