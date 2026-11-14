import { FabrivalArgumentError } from '@this/error';

import { RenderedLine } from '#p/RenderedLine';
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
 * padded (bare, if the right margin is unstyled) to meet it. Every line is
 * wrapped at the content width (the output width, less two inside a border): a
 * line of more columns is cut into pieces at column boundaries, each a line of
 * its own, a span cut in two becoming two spans of the same style. Each piece
 * which is continued ends with a `\\` marker, a span of {@link
 * SpanKind.CONTINUATION}, and each continuation piece begins with the cut
 * line's own indentation (its leading {@link SpanKind.INDENT} span), as a span
 * of that kind, unless fewer than {@link AnsiRenderer.HANGING_INDENT_MIN_ROOM}
 * columns would remain after it, in which case the piece starts flush left.
 * Columns are display width, measured by `@this/text-width`: a cut never splits
 * a grapheme cluster, and a two-column cluster which would straddle a cut moves
 * whole to the next piece.
 */
export class AnsiRenderer {
  /** @type {string} The depth, one of {@link AnsiRenderer.DEPTHS}. */
  #depth;

  /** @type {Palette} The palette. */
  #palette;

  /** @type {number} The output width, in columns. */
  #width;

  /**
   * Constructs an instance.
   *
   * @param {string} depth The depth, one of {@link AnsiRenderer.DEPTHS}.
   * @param {Palette} palette The palette.
   * @param {object} [options] Options: `width`, the output width in columns,
   *   a positive integer; {@link AnsiRenderer.DEFAULT_WIDTH} when absent.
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
    } else if (!Number.isInteger(width) || (width < 1)) {
      throw FabrivalArgumentError.mustBe('options.width', 'positive integer');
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

  /** @returns {number} The output width, in columns. */
  get width() {
    return this.#width;
  }

  /**
   * Renders spans to text.
   *
   * @param {Iterable<Span>} spans The spans.
   * @returns {string} The text.
   */
  render(spans) {
    const border   = this.#borderStyle();
    const margin   = this.#palette.styleFor(SpanKind.RIGHT_MARGIN);
    const padded   = (border !== null) || (margin.background !== null);
    const inner    = (border === null) ? this.#width : (this.#width - 2);
    const unbroken = [new RenderedLine()];
    let   any      = false;

    for (const span of spans) {
      if (!(span instanceof Span)) {
        throw FabrivalArgumentError.mustBe('spans', 'Iterable<Span>');
      }

      any = true;

      if (span.text === AnsiRenderer.#NEWLINE) {
        unbroken.push(new RenderedLine());
        continue;
      }

      unbroken[unbroken.length - 1]
        .add(span.kind, this.#palette.styleFor(span.kind), span.text);
    }

    if (!any) {
      return '';
    }

    const wrap = {
      continuation: this.#palette.styleFor(SpanKind.CONTINUATION),
      indent:       this.#palette.styleFor(SpanKind.INDENT),
      marker:       AnsiRenderer.CONTINUATION_MARKER,
      minRoom:      AnsiRenderer.HANGING_INDENT_MIN_ROOM
    };
    const lines = unbroken.flatMap((line) => line.wrapped(inner, wrap));
    const parts = [];

    if (border !== null) {
      parts.push(this.#spaces(border, this.#width), AnsiRenderer.#NEWLINE);
    }

    parts.push(lines.map((line) => {
      const lineParts = [];
      const shortfall = inner - line.columns;

      if (border !== null) {
        lineParts.push(this.#spaces(border, 1));
      }

      for (const { style, text } of line.parts) {
        lineParts.push(style.isEmpty
          ? text
          : `${this.sequenceFor(style)}${text}${AnsiRenderer.RESET}`);
      }

      if (padded && (shortfall > 0)) {
        lineParts.push(this.#spaces(margin, shortfall));
      }

      if (border !== null) {
        lineParts.push(this.#spaces(border, 1));
      }

      return lineParts.join('');
    }).join(AnsiRenderer.#NEWLINE));

    if (border !== null) {
      parts.push(AnsiRenderer.#NEWLINE, this.#spaces(border, this.#width));
    }

    return parts.join('');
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

  /**
   * Gets the style to draw the border with, if there is a border: the
   * palette's effective style for the border kind, when the palette names
   * that kind at all (a `default` entry alone draws no border).
   *
   * @returns {?Style} The style (possibly empty), or `null` if there is no
   *   border.
   */
  #borderStyle() {
    return this.#palette.has(SpanKind.BORDER.name)
      ? this.#palette.styleFor(SpanKind.BORDER)
      : null;
  }

  /**
   * Makes a run of spaces in a style: bare if the style is empty, otherwise
   * as one styled span.
   *
   * @param {Style} style The style.
   * @param {number} count How many spaces.
   * @returns {string} The text.
   */
  #spaces(style, count) {
    const spaces = ' '.repeat(count);

    return style.isEmpty
      ? spaces
      : `${this.sequenceFor(style)}${spaces}${AnsiRenderer.RESET}`;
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
   * @type {number} The fewest columns a continuation piece may be left with
   * after a hanging indent; with fewer, the piece starts flush left instead.
   */
  static HANGING_INDENT_MIN_ROOM = 20;

  /** @type {string} The continuation marker, which ends a continued piece. */
  static CONTINUATION_MARKER = '\\';

  /** @type {string} The control sequence introducer, `ESC [`. */
  static #CSI = '\x1b[';

  /** @type {string} The newline, which a span holds only on its own. */
  static #NEWLINE = '\n';

  /** @type {string} The reset sequence, which ends every styled span. */
  static RESET = `${AnsiRenderer.#CSI}0m`;

  static {
    Object.freeze(this);
  }
}
