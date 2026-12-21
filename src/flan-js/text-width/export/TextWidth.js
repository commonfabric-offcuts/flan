import stringWidth from 'string-width';

import { FlanArgError } from '@this/error';

import { TextCell } from '#x/TextCell';

/**
 * Display width of text, as a terminal lays it out: how many columns a
 * string takes, and the cells it takes them in. This is the one place the
 * project measures width; the renderer pads, borders, and wraps by it.
 *
 * The unit is the grapheme cluster (UAX #29, through `Intl.Segmenter`), so
 * a base character with its combining marks, a flag, a keycap, or an emoji
 * ZWJ sequence is one cell. A cell's width comes from `string-width`, at
 * most `2`: `2` for East Asian wide and fullwidth characters (UAX #11), for
 * emoji (UTS #51), and for a character with a spacing mark after it; `0`
 * for a cluster with no visible character (nonspacing marks on their own,
 * variation selectors, zero-width joiners and spaces, and control
 * characters, tabs and newlines included, except `SUB`; see {@link
 * TextWidth.#widthOfCluster}); and `1` otherwise, East Asian ambiguous
 * characters counting as narrow. What a particular terminal draws can still
 * differ; this is the implementation's expectation, which the skeleton of
 * `String` states, in its "Display width" and "The width of a grapheme
 * cluster" (`src/flan-system/skeletons/core/base/String.flan`).
 */
export class TextWidth {
  //
  // Static members
  //

  /** @type {Intl.Segmenter} The grapheme cluster segmenter. */
  static #SEGMENTER = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

  /**
   * @type {RegExp} Matches a text all of printable ASCII (space through `~`).
   * Each such character is a grapheme cluster of its own (no ASCII character
   * extends another, and the one ASCII pair that forms a cluster, CR LF, is
   * not printable) one column wide, so such a text needs no segmenting.
   */
  static #PRINTABLE_ASCII = /^[\x20-\x7e]*$/;

  /**
   * @type {Map<string, number>} The widths of clusters measured so far, by
   * their text; see {@link #widthOfCluster}.
   */
  static #WIDTHS = new Map();

  /**
   * @type {number} The most cluster widths {@link #WIDTHS} keeps. A cluster
   * is a few code units, so this bounds the memory to a few hundred
   * kilobytes.
   */
  static #WIDTHS_MAX = 4096;

  /**
   * Indicates whether a text is all printable ASCII (space through `~`), and
   * so is a cell per character, each one column wide: its width is its
   * length, and any stretch of it is whole cells.
   *
   * @param {string} text The text.
   * @returns {boolean} `true` iff it is.
   */
  static isPrintableAscii(text) {
    if (typeof text !== 'string') {
      throw FlanArgError.mustBe('text', 'string');
    }

    return TextWidth.#PRINTABLE_ASCII.test(text);
  }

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
      throw FlanArgError.mustBe('text', 'string');
    }

    return [...TextWidth.#cellsOf(text)];
  }

  /**
   * Gets the cells of a text as {@link TextWidth.cells} does, one at a time:
   * an iterator which finds each cell as it is asked for, so that walking a
   * long text holds no more than the cell at hand, however long the text is.
   *
   * @param {string} text The text.
   * @returns {Iterator<TextCell>} The cells, in order.
   */
  static cellIterator(text) {
    if (typeof text !== 'string') {
      throw FlanArgError.mustBe('text', 'string');
    }

    return TextWidth.#cellsOf(text);
  }

  /**
   * Gets the display width of a text, in columns.
   *
   * @param {string} text The text.
   * @returns {number} The width.
   */
  static of(text) {
    if (typeof text !== 'string') {
      throw FlanArgError.mustBe('text', 'string');
    }

    // We sum the cells as `cells()` finds them rather than keeping them, so
    // that this costs no memory however long the text is. An escape
    // sequence's cell has no width.
    let result   = 0;
    let runStart = 0;

    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) !== 0x1b) {
        continue;
      }

      const length = TextWidth.#escapeLengthAt(text, i);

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
   * The cells of a text, found as they are asked for: the grapheme clusters
   * of each run between escape sequences, and each sequence as a zero-width
   * cell. Called by {@link #cells} and {@link #cellIterator}, which check the
   * argument.
   *
   * @param {string} text The text.
   * @yields {TextCell} Each cell, in order.
   */
  static *#cellsOf(text) {
    let runStart = 0;

    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) !== 0x1b) {
        continue;
      }

      const length = TextWidth.#escapeLengthAt(text, i);

      if (length === 0) {
        continue;
      }

      yield* TextWidth.#clustersOf(text.slice(runStart, i));
      yield new TextCell(text.slice(i, i + length), 0);
      i += length - 1;
      runStart = i + 1;
    }

    yield* TextWidth.#clustersOf(text.slice(runStart));
  }

  /**
   * The grapheme clusters of a run of text, each as a cell with its width.
   *
   * @param {string} run The text, holding no recognized escape sequence.
   * @yields {TextCell} Each cluster's cell, in order.
   */
  static *#clustersOf(run) {
    // Segmenting even an empty run costs more than the rest of measuring a
    // short escape sequence, and runs between adjacent sequences are empty.
    if (run === '') {
      return;
    }

    if (TextWidth.#PRINTABLE_ASCII.test(run)) {
      // A cell per character, one column wide, with no segmenting.
      for (let i = 0; i < run.length; i++) {
        yield new TextCell(run[i], 1);
      }

      return;
    }

    for (const { segment } of TextWidth.#SEGMENTER.segment(run)) {
      yield new TextCell(segment, TextWidth.#widthOfCluster(segment));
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
    // As in `#clustersOf()`, an empty run is not segmented, and nor is one
    // of printable ASCII.
    if (run === '') {
      return 0;
    } else if (TextWidth.#PRINTABLE_ASCII.test(run)) {
      return run.length;
    }

    let result = 0;

    for (const { segment } of TextWidth.#SEGMENTER.segment(run)) {
      result += TextWidth.#widthOfCluster(segment);
    }

    return result;
  }

  /**
   * Measures the standard terminal escape sequence starting at an `ESC` in
   * the text, by its general form and without parsing it exactly: a control
   * sequence (CSI: `ESC [`, parameter bytes `0x30` through `0x3f`,
   * intermediate bytes `0x20` through `0x2f`, and one final byte `0x40`
   * through `0x7e`); a control string (see {@link
   * TextWidth.#controlStringLengthAt}); an escape sequence with intermediate
   * bytes, such as a character set designation `ESC ( B` (see {@link
   * TextWidth.#intermediateEscapeLengthAt}); or any other two-character
   * sequence of `ESC` and a final byte `0x30` through `0x7e`, such as
   * `ESC 7` or `ESC c`. The byte after the `ESC` decides the form, as in the
   * DEC parser's escape state, which dispatches `ESC` and a final byte `0x30`
   * through `0x7e` other than those that introduce a control sequence or a
   * control string. An `ESC` that fits no form, such as one ending the text,
   * is an ordinary control character. That includes an `ESC` followed by
   * `DEL` or by a control character other than `CAN`, `SUB`, and `ESC`,
   * which the DEC parser and xterm ignore or execute without leaving the
   * escape state.
   *
   * No form's scan passes the next `ESC` after the one it starts at, so
   * measuring at each `ESC` of a text in turn takes time linear in its
   * length.
   *
   * @param {string} text The text.
   * @param {number} at The index of the `ESC`.
   * @returns {number} The sequence's length in code units, or `0` if no
   *   sequence starts there.
   */
  static #escapeLengthAt(text, at) {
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
        return TextWidth.#controlStringLengthAt(text, at, true);
      }

      // `P`, `X`, `^`, `_`: DCS, SOS, PM, APC.
      case 0x50:
      case 0x58:
      case 0x5e:
      case 0x5f: {
        return TextWidth.#controlStringLengthAt(text, at, false);
      }

      default: {
        if ((next >= 0x20) && (next <= 0x2f)) {
          return TextWidth.#intermediateEscapeLengthAt(text, at);
        }

        return ((next >= 0x30) && (next <= 0x7e)) ? 2 : 0;
      }
    }
  }

  /**
   * Measures the escape sequence with intermediate bytes starting at an `ESC`
   * in the text: `ESC`, one or more intermediate bytes `0x20` through `0x2f`,
   * and a final byte `0x30` through `0x7e`, as the DEC parser's escape
   * intermediate state collects and dispatches it, and as xterm does through
   * its tables for each intermediate (the character set designations
   * `ESC (`, `ESC )`, `ESC *`, `ESC +`, `ESC -`, `ESC .`, and `ESC /`, and
   * `ESC #`, `ESC %`, `ESC SP`, and the rest), two-byte designators such as
   * `ESC ( % 5` included. A terminal displays none of it, and the sequence
   * ends where a terminal ends it, at the first of:
   *
   * * The final byte, which is part of the sequence.
   * * An `ESC`, which cancels the sequence in the DEC parser and in every
   *   terminal surveyed. The sequence ends just before it, and it is measured
   *   on its own, as the start of whatever sequence follows it.
   * * `CAN` or `SUB`, which abort the sequence, likewise in the DEC parser
   *   and in every terminal surveyed. The sequence ends just before it, and
   *   it is measured on its own, as a control character: `CAN` of zero width,
   *   and `SUB` of one column (see {@link TextWidth.#widthOfCluster}).
   * * The end of the text, since no terminal surveyed displays a sequence
   *   still being received.
   *
   * Every other character is part of the sequence, since no terminal
   * surveyed displays it:
   *
   * * The other control characters, which the DEC parser and every terminal
   *   surveyed execute without leaving the sequence, and `DEL`, which they
   *   all ignore.
   * * The C1 controls (`0x80` through `0x9f`), which xterm ignores in UTF-8,
   *   as Alacritty does, while the DEC parser, WezTerm, and GNOME VTE take
   *   them as cancelling the sequence.
   * * The characters `U+00A0` and above, outside the general form, which
   *   xterm reads as follows, and this measure with it: `U+00A0` through
   *   `U+00FF` as their counterparts `0x20` through `0x7f` (as the DEC parser
   *   reads its 8-bit codes), so that `U+00A0` through `U+00AF` are
   *   intermediates, `U+00B0` through `U+00FE` final bytes, and `U+00FF`
   *   ignored; and any character above `U+00FF` as a final byte. The
   *   exception in xterm is a combining character of zero width, which it
   *   attaches to the cell before it without leaving the sequence; this
   *   measure takes it as a final byte like any other. GNOME VTE ends the
   *   sequence at any of these characters, Alacritty ignores them, and
   *   WezTerm acts on their UTF-8 bytes one at a time; none displays them.
   *
   * "The DEC parser" and "the terminals surveyed" are as in {@link
   * TextWidth.#controlStringLengthAt}.
   *
   * @param {string} text The text.
   * @param {number} at The index of the `ESC`, which an intermediate byte
   *   follows.
   * @returns {number} The sequence's length in code units.
   */
  static #intermediateEscapeLengthAt(text, at) {
    for (let i = at + 2; i < text.length; i++) {
      const ch = text.charCodeAt(i);

      if ((ch === 0x18) || (ch === 0x1a) || (ch === 0x1b)) {
        return i - at;
      } else if ((ch >= 0x30) && (ch <= 0x7e)) {
        return i + 1 - at;
      } else if ((ch >= 0xb0) && (ch <= 0xfe)) {
        return i + 1 - at;
      } else if (ch > 0xff) {
        // One code point, so a surrogate pair is the final byte whole.
        const isPair = (ch >= 0xd800) && (ch <= 0xdbff)
          && (text.charCodeAt(i + 1) >= 0xdc00)
          && (text.charCodeAt(i + 1) <= 0xdfff);

        return (isPair ? (i + 2) : (i + 1)) - at;
      }
    }

    return text.length - at;
  }

  /**
   * Measures the control string starting at an `ESC` in the text: an
   * operating system command (OSC, `ESC ]`) or one of the other control
   * strings (DCS, SOS, PM, and APC: `ESC P`, `ESC X`, `ESC ^`, and `ESC _`).
   * A terminal never displays a control string's payload, whether or not the
   * string is terminated, and the string ends where a terminal ends it, at
   * the first of:
   *
   * * The string terminator `ESC \`, or for an OSC also `BEL`. The
   *   terminator is part of the string. `ESC \` is the DEC parser's; `BEL`
   *   ending an OSC is xterm's extension, which the other terminals surveyed
   *   share and the DEC parser lacks. In the other control strings, `BEL`
   *   ends nothing in any of them.
   * * An `ESC` that does not begin the string terminator, one ending the text
   *   included, which cancels the string in the DEC parser and in every
   *   terminal surveyed. The string ends just before it, and it is measured on
   *   its own, as the start of whatever sequence follows it.
   * * `CAN` or `SUB`, which abort the string, likewise in the DEC parser and
   *   in every terminal surveyed. The string ends just before it, and it is
   *   measured on its own, as a control character: `CAN` of zero width, and
   *   `SUB` of one column (see {@link TextWidth.#widthOfCluster}).
   * * The end of the text, since no terminal surveyed displays a payload
   *   still being received.
   *
   * Every other character is payload: the other control characters, as in
   * the DEC parser and xterm by default, and the C1 controls (`0x80` through
   * `0x9f`), which xterm ignores in UTF-8 while GNOME VTE and WezTerm take
   * some of them as introducers and as the string terminator.
   *
   * "The DEC parser" is the state machine Paul Williams describes, and "the
   * terminals surveyed" are xterm, Alacritty, WezTerm, and GNOME VTE, as
   * their parsers' sources show; all are listed in this package's
   * `README.md`, under "References".
   *
   * @param {string} text The text.
   * @param {number} at The index of the `ESC`.
   * @param {boolean} isOsc Whether the string is an OSC, which `BEL` ends.
   * @returns {number} The string's length in code units.
   */
  static #controlStringLengthAt(text, at, isOsc) {
    for (let i = at + 2; i < text.length; i++) {
      const ch = text.charCodeAt(i);

      if ((ch === 0x07) && isOsc) {
        return i + 1 - at;
      } else if (ch === 0x1b) {
        return (text.charCodeAt(i + 1) === 0x5c) ? (i + 2 - at) : (i - at);
      } else if ((ch === 0x18) || (ch === 0x1a)) {
        return i - at;
      }
    }

    return text.length - at;
  }

  /**
   * Gets the width of one grapheme cluster, clamped to the three widths a
   * cell may have. The control character `SUB` (`0x1a`), always a cluster
   * of its own, takes one column, as xterm displays it in its default VT420
   * identity (`DFT_DECID` in xterm's `ptyx.h`): as the error character
   * U+2426 (`CASE_SUB` in xterm's `charproc.c`), which GNOME VTE also
   * displays, and which Alacritty and WezTerm do not. The sources are
   * listed in this package's `README.md`, under "References".
   *
   * A cluster's width depends on its text alone, and measuring it is most of
   * the cost of measuring text, while text repeats a small set of clusters;
   * so the widths found are kept, up to {@link TextWidth.#WIDTHS_MAX} of
   * them, starting over when that many are kept.
   *
   * @param {string} cluster The cluster.
   * @returns {number} The width, `0`, `1`, or `2`.
   */
  static #widthOfCluster(cluster) {
    const widths = TextWidth.#WIDTHS;
    const known  = widths.get(cluster);

    if (known !== undefined) {
      return known;
    }

    const width = (cluster === '\x1a')
      ? 1
      : Math.min(
        Math.max(stringWidth(cluster, { countAnsiEscapeCodes: true }), 0), 2);

    if (widths.size >= TextWidth.#WIDTHS_MAX) {
      widths.clear();
    }

    widths.set(cluster, width);

    return width;
  }

  static {
    Object.freeze(this);
  }
}
