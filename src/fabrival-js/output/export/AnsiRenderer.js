import { FabrivalArgumentError } from '@this/error';

import { AnsiRendering } from '#p/AnsiRendering';
import { Color } from '#x/Color';
import { Palette } from '#x/Palette';
import { Span } from '#x/Span';
import { SpanKind } from '#x/SpanKind';
import { Style } from '#x/Style';

/**
 * Renderer of spans to text with ANSI SGR styling, at one of three color
 * depths, by the rules the manual's `fvi/fvi-tty.md` states: a styled span
 * begins with one SGR sequence (attributes, then foreground, then background)
 * and ends with the reset sequence; an unstyled span is its text alone; a span
 * which is a newline is always its text alone; spans are never merged. When the
 * palette gives {@link SpanKind.RIGHT_MARGIN} a background, each line is padded
 * with spaces through the output width, as a span of that kind. When the
 * palette names {@link SpanKind.BORDER}, the rendering is surrounded by a
 * one-space border at the output width, as spans of that kind, with each line
 * padded (bare, if the right margin is unstyled) to reach it. Every line is
 * wrapped at the content width (the output width, less two inside a border): a
 * line of more columns is cut into pieces at column boundaries, each a line of
 * its own, a span cut in two becoming two spans of the same style. Each piece
 * which is continued ends with a `\\` marker, a span of
 * {@link SpanKind.CONTINUATION}, and each continuation piece begins with the
 * cut line's own indentation (its leading {@link SpanKind.INDENT} span), as a
 * span of that kind, unless fewer than
 * {@link AnsiRenderer.HANGING_INDENT_MIN_ROOM} columns would remain after it,
 * in which case the piece starts flush left. Columns are display width,
 * measured by `@this/text-width`: a cut never splits a grapheme cluster, and a
 * two-column cluster which would straddle a cut moves whole to the next piece.
 * At {@link AnsiRenderer.UNLIMITED_WIDTH} there is no width to wrap at or to
 * pad through: no line is cut, the right margin is not written, and the
 * palette may not name {@link SpanKind.BORDER}.
 */
export class AnsiRenderer {
  /** @type {string} The depth, one of {@link AnsiRenderer.DEPTHS}. */
  #depth;

  /** @type {Palette} The palette. */
  #palette;

  /**
   * @type {number} The output width, in columns, or
   * {@link AnsiRenderer.UNLIMITED_WIDTH}.
   */
  #width;

  /**
   * Constructs an instance.
   *
   * @param {string} depth The depth, one of {@link AnsiRenderer.DEPTHS}.
   * @param {Palette} palette The palette.
   * @param {object} [options] Options: `width`, the output width in columns,
   *   an integer from {@link AnsiRenderer.MIN_WIDTH} through
   *   {@link AnsiRenderer.MAX_WIDTH}, or {@link AnsiRenderer.UNLIMITED_WIDTH};
   *   {@link AnsiRenderer.DEFAULT_WIDTH} when absent.
   * @throws {FabrivalArgumentError} Thrown if an argument is not as
   *   described, or if the width is unlimited and the palette names
   *   {@link SpanKind.BORDER}.
   */
  constructor(depth, palette, options = {}) {
    if (!AnsiRenderer.DEPTHS.includes(depth)) {
      throw FabrivalArgumentError.unknownColorDepth(depth);
    } else if (!(palette instanceof Palette)) {
      throw FabrivalArgumentError.mustBe('palette', 'Palette');
    } else if ((options === null) || (typeof options !== 'object')) {
      throw FabrivalArgumentError.mustBe('options', 'object');
    }

    const { width = AnsiRenderer.DEFAULT_WIDTH, ...rest } = options;
    const unknown = Object.keys(rest);

    if (unknown.length !== 0) {
      throw FabrivalArgumentError.unknownOption('options', unknown[0]);
    } else if ((width !== AnsiRenderer.UNLIMITED_WIDTH)
        && !AnsiRenderer.isWidthInRange(width)) {
      throw FabrivalArgumentError.mustBeOneOf('options.width', [
        `integer from ${AnsiRenderer.MIN_WIDTH} through ${AnsiRenderer.MAX_WIDTH}`,
        'Infinity'
      ]);
    } else if ((width === AnsiRenderer.UNLIMITED_WIDTH)
        && palette.has(SpanKind.BORDER.name)) {
      throw FabrivalArgumentError.borderNeedsWidth();
    }

    this.#depth   = depth;
    this.#palette = palette;
    this.#width   = width;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The depth. */
  get depth() {
    return this.#depth;
  }

  /** @returns {Palette} The palette. */
  get palette() {
    return this.#palette;
  }

  /**
   * @returns {number} The output width, in columns, or
   * {@link AnsiRenderer.UNLIMITED_WIDTH}.
   */
  get width() {
    return this.#width;
  }

  /**
   * Renders spans to text: the rendering an `AnsiPassSink` makes a line at a
   * time, made whole. A span whose text is a newline ends a line.
   *
   * @param {Iterable<Span>} spans The spans.
   * @returns {string} The text.
   */
  render(spans) {
    const pieces    = [];
    const rendering = new AnsiRendering(this, (text) => pieces.push(text));

    for (const span of spans) {
      if (!(span instanceof Span)) {
        throw FabrivalArgumentError.mustBe('spans', 'Iterable<Span>');
      }

      if (span.text === AnsiRenderer.#NEWLINE) {
        rendering.newline();
      } else {
        rendering.add(span.kind, span.text);
      }
    }

    rendering.end();

    return pieces.join('');
  }

  /**
   * Makes the SGR sequence which begins a span of the given style, at this
   * instance's depth.
   *
   * @param {Style} style The style.
   * @returns {string} The sequence.
   */
  sequenceFor(style) {
    if (!(style instanceof Style)) {
      throw FabrivalArgumentError.mustBe('style', 'Style');
    }

    const params = [];

    if (style.bold) {
      params.push(1);
    }

    if (style.dim) {
      params.push(2);
    }

    if (style.color !== null) {
      params.push(...this.#colorParams(style.color, true));
    }

    if (style.background !== null) {
      params.push(...this.#colorParams(style.background, false));
    }

    return `${AnsiRenderer.#CSI}${params.join(';')}m`;
  }

  /**
   * Makes the SGR parameters for a color at this instance's depth, as a
   * foreground or as a background.
   *
   * @param {Color} color The color.
   * @param {boolean} foreground Whether it is the foreground (else the
   *   background).
   * @returns {Array<number>} The parameters.
   */
  #colorParams(color, foreground) {
    switch (this.#depth) {
      case AnsiRenderer.DEPTH_ANSI16: {
        return [foreground ? color.codeAnsi16 : color.backgroundCodeAnsi16];
      }

      case AnsiRenderer.DEPTH_XTERM256: {
        return [foreground ? 38 : 48, 5, color.index];
      }

      default: {
        return [foreground ? 38 : 48, 2, ...color.rgbComponents];
      }
    }
  }

  //
  // Static members
  //

  /** @type {string} Depth name: the sixteen standard colors. */
  static DEPTH_ANSI16 = 'ansi16';

  /** @type {string} Depth name: the 256-color palette. */
  static DEPTH_XTERM256 = 'xterm256';

  /** @type {string} Depth name: 24-bit RGB. */
  static DEPTH_RGB = 'rgb';

  /** @type {ReadonlyArray<string>} All the depth names. */
  static DEPTHS = Object.freeze([
    AnsiRenderer.DEPTH_ANSI16, AnsiRenderer.DEPTH_XTERM256,
    AnsiRenderer.DEPTH_RGB
  ]);

  /** @type {number} The output width when none is given. */
  static DEFAULT_WIDTH = 80;

  /**
   * @type {number} The widest output width which is a number of columns.
   * With a border or a right margin that has a background, a rendering
   * takes about this many characters per line.
   */
  static MAX_WIDTH = 10_000;

  /**
   * @type {number} The narrowest output width, in columns. It keeps wrapping
   * clear of the widths at which a piece could hold no text: the content
   * width is at least this less two for a border, and a piece keeps at least
   * {@link AnsiRenderer.HANGING_INDENT_MIN_ROOM} columns after a hanging
   * indent, either of which is more than the marker's column and a
   * two-column cluster.
   */
  static MIN_WIDTH = 50;

  /**
   * @type {number} The output width which is no limit: `Infinity`, so that
   * every line is within it.
   */
  static UNLIMITED_WIDTH = Infinity;

  /**
   * @type {number} The fewest columns a continuation piece may be left with
   * after a hanging indent; with fewer, the piece starts flush left instead.
   */
  static HANGING_INDENT_MIN_ROOM = AnsiRendering.HANGING_INDENT_MIN_ROOM;

  /** @type {string} The continuation marker, which ends a continued piece. */
  static CONTINUATION_MARKER = AnsiRendering.CONTINUATION_MARKER;

  /** @type {string} The control sequence introducer, `ESC [`. */
  static #CSI = '\x1b[';

  /** @type {string} The newline, which a span holds only on its own. */
  static #NEWLINE = '\n';

  /** @type {string} The reset sequence, which ends every styled span. */
  static RESET = AnsiRendering.RESET;

  /**
   * Clamps a column count, such as a terminal reports, to the range of
   * output widths, {@link AnsiRenderer.MIN_WIDTH} through
   * {@link AnsiRenderer.MAX_WIDTH}.
   *
   * @param {number} columns The column count, a positive integer.
   * @returns {number} The clamped width.
   */
  static clampWidth(columns) {
    return Math.min(
      Math.max(columns, AnsiRenderer.MIN_WIDTH), AnsiRenderer.MAX_WIDTH);
  }

  /**
   * Indicates whether the given thing is an output width which is a number
   * of columns: an integer from {@link AnsiRenderer.MIN_WIDTH} through
   * {@link AnsiRenderer.MAX_WIDTH}. {@link AnsiRenderer.UNLIMITED_WIDTH} is
   * not one.
   *
   * @param {*} value The thing in question.
   * @returns {boolean} `true` iff it is.
   */
  static isWidthInRange(value) {
    return Number.isInteger(value)
      && (value >= AnsiRenderer.MIN_WIDTH) && (value <= AnsiRenderer.MAX_WIDTH);
  }

  static {
    Object.freeze(this);
  }
}
