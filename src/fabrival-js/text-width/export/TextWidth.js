import stringWidth from 'string-width';

import { FabrivalArgumentError } from '@this/error';

import { ForwardSearch } from '#p/ForwardSearch';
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
 * expectation, which the manual's `fvi/fvi-tty.md` states.
 */
export class TextWidth {
  //
  // Static members
  //

  /** @type {Intl.Segmenter} The grapheme cluster segmenter. */
  static #SEGMENTER = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

  /**
   * Gets the cells of a text: its grapheme clusters, each with its width,
   * and any standard terminal escape sequence (recognized by its general
   * form; see {@link TextWidth.#escapeLengthAt}) as a zero-width cell holding
   * the sequence's text, so that a renderer round-trips it.
   *
   * @param {string} text The text.
   * @returns {Array<TextCell>} The cells, in order; empty for the empty
   *   text.
   */
  static cells(text) {
    if (typeof text !== 'string') {
      throw FabrivalArgumentError.mustBe('text', 'string');
    }

    const result    = [];
    let   belSearch = null;
    let   stSearch  = null;
    let   runStart  = 0;

    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) !== 0x1b) {
        continue;
      }

      belSearch ??= new ForwardSearch(text, '\x07');
      stSearch  ??= new ForwardSearch(text, '\x1b\\');

      const length =
        TextWidth.#escapeLengthAt(text, i, belSearch, stSearch);

      if (length === 0) {
        continue;
      }

      TextWidth.#pushClusters(result, text.slice(runStart, i));
      result.push(new TextCell(text.slice(i, i + length), 0));
      i += length - 1;
      runStart = i + 1;
    }

    TextWidth.#pushClusters(result, text.slice(runStart));
    return result;
  }

  /**
   * Gets the display width of a text, in columns.
   *
   * @param {string} text The text.
   * @returns {number} The width.
   */
  static of(text) {
    if (typeof text !== 'string') {
      throw FabrivalArgumentError.mustBe('text', 'string');
    }

    // The cells as `cells()` finds them, summed as they are found rather
    // than kept, so that this costs no memory however long the text is. An
    // escape sequence's cell has no width.
    let result    = 0;
    let belSearch = null;
    let stSearch  = null;
    let runStart  = 0;

    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) !== 0x1b) {
        continue;
      }

      belSearch ??= new ForwardSearch(text, '\x07');
      stSearch  ??= new ForwardSearch(text, '\x1b\\');

      const length =
        TextWidth.#escapeLengthAt(text, i, belSearch, stSearch);

      if (length === 0) {
        continue;
      }

      result  += TextWidth.#widthOfClusters(text.slice(runStart, i));
      i       += length - 1;
      runStart = i + 1;
    }

    return result + TextWidth.#widthOfClusters(text.slice(runStart));
  }

  /**
   * Appends the grapheme clusters of a run of text, each with its width.
   *
   * @param {Array<TextCell>} result The cells to append to.
   * @param {string} run The text, holding no recognized escape sequence.
   */
  static #pushClusters(result, run) {
    for (const { segment } of TextWidth.#SEGMENTER.segment(run)) {
      result.push(new TextCell(segment, TextWidth.#widthOfCluster(segment)));
    }
  }

  /**
   * Gets the width of a run of text, the sum of its grapheme clusters'
   * widths.
   *
   * @param {string} run The text, holding no recognized escape sequence.
   * @returns {number} The width.
   */
  static #widthOfClusters(run) {
    let result = 0;

    for (const { segment } of TextWidth.#SEGMENTER.segment(run)) {
      result += TextWidth.#widthOfCluster(segment);
    }

    return result;
  }

  /**
   * Measures the standard terminal escape sequence starting at an `ESC` in
   * the text, by the general forms of ECMA-48 and without parsing it
   * exactly: a control sequence (CSI: `ESC [`, parameter bytes `0x30`
   * through `0x3f`, intermediate bytes `0x20` through `0x2f`, and one final
   * byte `0x40` through `0x7e`); an operating system command (OSC: `ESC ]`,
   * up to `BEL` or the string terminator `ESC \`); the other control
   * strings (DCS, SOS, PM, and APC: `ESC P`, `ESC X`, `ESC ^`, and `ESC _`,
   * up to the string terminator); or any other two-character sequence of
   * `ESC` and a byte `0x40` through `0x5f`. An `ESC` that fits no form, such
   * as one ending the text or an unterminated control string, is an
   * ordinary control character.
   *
   * A control string's terminator is found by `belSearch` and `stSearch`,
   * which search this same text and keep their answers between calls, so
   * that measuring at each `ESC` of a text in turn takes time linear in its
   * length, however many unterminated control strings it holds.
   *
   * @param {string} text The text.
   * @param {number} at The index of the `ESC`.
   * @param {ForwardSearch} belSearch The search of the text for `BEL`.
   * @param {ForwardSearch} stSearch The search of the text for the string
   *   terminator `ESC \`.
   * @returns {number} The sequence's length in code units, or `0` if no
   *   sequence starts there.
   */
  static #escapeLengthAt(text, at, belSearch, stSearch) {
    const next = text.charCodeAt(at + 1);

    if (Number.isNaN(next)) {
      return 0;
    }

    switch (next) {
      // `[`: a control sequence (CSI).
      case 0x5b: {
        let i = at + 2;
        while ((text.charCodeAt(i) >= 0x30) && (text.charCodeAt(i) <= 0x3f)) {
          i++;
        }
        while ((text.charCodeAt(i) >= 0x20) && (text.charCodeAt(i) <= 0x2f)) {
          i++;
        }
        const final = text.charCodeAt(i);
        return ((final >= 0x40) && (final <= 0x7e)) ? (i + 1 - at) : 0;
      }

      // `]`: an operating system command (OSC).
      case 0x5d: {
        const bel = belSearch.indexFrom(at + 2);
        const st  = stSearch.indexFrom(at + 2);
        if ((bel !== -1) && ((st === -1) || (bel < st))) {
          return bel + 1 - at;
        }
        return (st === -1) ? 0 : (st + 2 - at);
      }

      // DCS, SOS, PM, APC.
      case 0x50:
      case 0x58:
      case 0x5e:
      case 0x5f: {
        const st = stSearch.indexFrom(at + 2);
        return (st === -1) ? 0 : (st + 2 - at);
      }

      default: {
        return ((next >= 0x40) && (next <= 0x5f)) ? 2 : 0;
      }
    }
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
