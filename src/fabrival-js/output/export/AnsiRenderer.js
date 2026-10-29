import { FabrivalArgumentError } from '@this/error';

import { Color } from '#x/Color';
import { Palette } from '#x/Palette';
import { Span } from '#x/Span';
import { SpanKind } from '#x/SpanKind';
import { Style } from '#x/Style';

/**
 * Renderer of spans to text with ANSI SGR styling, at one of three color
 * depths, by the rules the manual's `fvi.md` states: a styled span begins
 * with one SGR sequence (attributes, then foreground, then background) and
 * ends with the reset sequence; an unstyled span is its text alone; a span
 * which is a newline is always its text alone; spans are never merged. When
 * the palette gives {@link SpanKind.RIGHT_MARGIN} a background, each line is
 * padded with spaces through the output width, as a span of that kind. When
 * the palette names {@link SpanKind.BORDER}, the rendering is surrounded by
 * a one-space border at the output width, as spans of that kind, with each
 * line padded (bare, if the right margin is unstyled) to meet it. Every
 * line is wrapped at the content width (the output width, less two inside a
 * border): a line of more columns is cut into pieces at column boundaries,
 * each a line of its own, a span cut in two becoming two spans of the same
 * style.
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
        .add(this.#palette.styleFor(span.kind), span.text);
    }

    if (!any) {
      return '';
    }

    const lines = unbroken.flatMap((line) => line.wrapped(inner));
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

/**
 * One part of a line: a style and the text written in it. Columns are
 * counted as code points, which stands in for the display width.
 */
class LinePart {
  /** @type {Style} The style, possibly empty. */
  style;

  /** @type {string} The text. */
  text;

  /** @type {number} The columns the text takes. */
  columns;

  /**
   * Constructs an instance.
   *
   * @param {Style} style The style.
   * @param {string} text The text.
   */
  constructor(style, text) {
    this.style   = style;
    this.text    = text;
    this.columns = [...text].length;
    Object.freeze(this);
  }

  /**
   * Splits this part at a column, into the part up to it and the part from
   * it on, both in this part's style.
   *
   * @param {number} column The column, between `1` and `columns - 1`.
   * @returns {[LinePart, LinePart]} The two parts.
   */
  splitAt(column) {
    const points = [...this.text];

    return [
      new LinePart(this.style, points.slice(0, column).join('')),
      new LinePart(this.style, points.slice(column).join(''))
    ];
  }

  static {
    Object.freeze(this);
  }
}

/**
 * One line of a rendering in progress: its parts and its column count.
 */
class RenderedLine {
  /** @type {Array<LinePart>} The parts, in order. */
  parts = [];

  /** @type {number} The columns of text so far. */
  columns = 0;

  /**
   * Adds a part.
   *
   * @param {Style} style The style.
   * @param {string} text The text.
   */
  add(style, text) {
    this.#addPart(new LinePart(style, text));
  }

  /**
   * Wraps this line at a width: cuts it into lines of at most that many
   * columns, at column boundaries, a part which straddles a cut becoming a
   * part of each line. A line within the width is returned as is; no
   * empty line is ever made, so a line of exactly the width stays one line.
   *
   * @param {number} width The width, a positive integer.
   * @returns {Array<RenderedLine>} The lines.
   */
  wrapped(width) {
    if (this.columns <= width) {
      return [this];
    }

    const lines = [new RenderedLine()];

    for (let part of this.parts) {
      for (;;) {
        const line = lines[lines.length - 1];
        const room = width - line.columns;

        if (part.columns <= room) {
          line.#addPart(part);
          break;
        } else if (room === 0) {
          lines.push(new RenderedLine());
          continue;
        }

        const [head, tail] = part.splitAt(room);

        line.#addPart(head);
        lines.push(new RenderedLine());
        part = tail;
      }
    }

    return lines;
  }

  /**
   * Adds a part, skipping an empty one.
   *
   * @param {LinePart} part The part.
   */
  #addPart(part) {
    if (part.columns !== 0) {
      this.parts.push(part);
      this.columns += part.columns;
    }
  }

  static {
    Object.freeze(this);
  }
}
