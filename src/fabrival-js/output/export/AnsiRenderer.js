import { FabrivalArgumentError } from '@this/error';
import { TextWidth } from '@this/text-width';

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

    const wrapStyles = {
      continuation: this.#palette.styleFor(SpanKind.CONTINUATION),
      indent:       this.#palette.styleFor(SpanKind.INDENT)
    };
    const lines = unbroken.flatMap((line) => line.wrapped(inner, wrapStyles));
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

/**
 * One part of a line: a span kind, a style, and the text written in it, as
 * the cells the text takes, each a grapheme cluster with its display width.
 */
class LinePart {
  /** @type {SpanKind} The kind. */
  kind;

  /** @type {Style} The style, possibly empty. */
  style;

  /** @type {string} The text. */
  text;

  /** @type {Array<import('@this/text-width').TextCell>} The text's cells. */
  cells;

  /** @type {number} The columns the text takes. */
  columns;

  /**
   * Constructs an instance.
   *
   * @param {SpanKind} kind The kind.
   * @param {Style} style The style.
   * @param {string} text The text.
   * @param {Array<import('@this/text-width').TextCell>} [cells] The text's
   *   cells, when already known.
   */
  constructor(kind, style, text, cells = TextWidth.cells(text)) {
    this.kind    = kind;
    this.style   = style;
    this.text    = text;
    this.cells   = cells;
    this.columns = cells.reduce((sum, cell) => sum + cell.width, 0);
    Object.freeze(this);
  }

  /**
   * Gets the part holding a run of this part's cells, in this part's kind
   * and style: this part itself when the run is all of its cells.
   *
   * @param {number} start The index of the run's first cell.
   * @param {number} end The index just past the run's last cell.
   * @returns {LinePart} The part.
   */
  slice(start, end) {
    if ((start === 0) && (end === this.cells.length)) {
      return this;
    }

    const cells = this.cells.slice(start, end);
    const text  = cells.map((cell) => cell.text).join('');

    return new LinePart(this.kind, this.style, text, cells);
  }

  static {
    Object.freeze(this);
  }
}

/**
 * A position within the parts of a line being wrapped, marking what remains
 * to be placed: the parts from one cell of one part onward. Taking from it
 * moves it forward, so that wrapping a line looks at each cell a bounded
 * number of times, however many pieces the line is cut into.
 */
class PartCursor {
  /** @type {ReadonlyArray<LinePart>} The parts. */
  #parts;

  /** @type {number} The index of the part the position is in. */
  #index = 0;

  /** @type {number} The index of the position's cell within its part. */
  #cell = 0;

  /** @type {number} The columns of the position's part before its cell. */
  #passed = 0;

  /** @type {number} The columns which remain. */
  #columns;

  /**
   * Constructs an instance, at the start of the parts.
   *
   * @param {ReadonlyArray<LinePart>} parts The parts.
   * @param {number} columns The columns the parts take, all told.
   */
  constructor(parts, columns) {
    this.#parts   = parts;
    this.#columns = columns;
  }

  /** @returns {number} The columns which remain. */
  get columns() {
    return this.#columns;
  }

  /**
   * Takes everything which remains: the rest of the position's part, and
   * every part after it.
   *
   * @returns {Array<LinePart>} What was taken.
   */
  takeAll() {
    const taken = [];

    while (this.#index < this.#parts.length) {
      taken.push(this.#takeRestOfPart());
    }

    return taken;
  }

  /**
   * Takes as many of the remaining parts (and cells of the first part which
   * does not fit whole) as fit in a number of columns. Zero-width cells
   * after the last cell which fits are taken with it. At least one cell is
   * always taken, so that a cell wider than the room still makes progress.
   *
   * @param {number} room The columns available.
   * @returns {Array<LinePart>} What was taken.
   */
  take(room) {
    const taken = [];
    let   left  = room;

    while (this.#index < this.#parts.length) {
      const part = this.#parts[this.#index];
      const rest = part.columns - this.#passed;

      if (rest <= left) {
        taken.push(this.#takeRestOfPart());
        left -= rest;
        continue;
      }

      const { cells } = part;
      const start     = this.#cell;
      let   end       = start;
      let   used      = 0;

      while ((end < cells.length) && (used + cells[end].width <= left)) {
        used += cells[end].width;
        end++;
      }

      if ((end === start) && (taken.length === 0) && (end < cells.length)) {
        // Nothing fits, so the first cell is taken anyway.
        used = cells[end].width;
        end++;
      }

      if (end !== start) {
        taken.push(part.slice(start, end));
      }

      this.#cell     = end;
      this.#passed  += used;
      this.#columns -= used;
      break;
    }

    return taken;
  }

  /**
   * Takes the rest of the position's part, moving to the start of the next.
   *
   * @returns {LinePart} The rest of the part, possibly with no text.
   */
  #takeRestOfPart() {
    const part   = this.#parts[this.#index];
    const result = part.slice(this.#cell, part.cells.length);

    this.#columns -= part.columns - this.#passed;
    this.#index++;
    this.#cell   = 0;
    this.#passed = 0;

    return result;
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
   * @param {SpanKind} kind The kind.
   * @param {Style} style The style.
   * @param {string} text The text.
   */
  add(kind, style, text) {
    this.#addPart(new LinePart(kind, style, text));
  }

  /**
   * Wraps this line at a width: cuts it into lines of at most that many
   * columns, at cell boundaries, a part which straddles a cut becoming a
   * part of each line. Each line but the last ends with the continuation
   * marker, which takes one column of it; each line but the first begins
   * with the hanging indent, a run of spaces as wide as this line's own
   * leading indentation, unless fewer than
   * {@link AnsiRenderer.HANGING_INDENT_MIN_ROOM} columns would then remain,
   * in which case there is none. A cell is never split: a two-column cell
   * which would straddle a cut moves whole to the next line, leaving the
   * line before it a column short (a cell too wide to fit even a line of
   * its own is placed anyway). A line within the width is returned as is.
   *
   * @param {number} width The width, a positive integer.
   * @param {{ continuation: Style, indent: Style }} styles The styles for
   *   the marker and the hanging indent.
   * @returns {Array<RenderedLine>} The lines.
   */
  wrapped(width, styles) {
    if (this.columns <= width) {
      return [this];
    }

    const first   = this.parts[0];
    const hangFor = (first.kind === SpanKind.INDENT) ? first.columns : 0;
    const hang    = ((width - hangFor) < AnsiRenderer.HANGING_INDENT_MIN_ROOM)
      ? 0
      : hangFor;
    const lines   = [];
    const rest    = new PartCursor(this.parts, this.columns);

    for (;;) {
      const line = new RenderedLine();

      if ((lines.length !== 0) && (hang > 0)) {
        line.#addPart(
          new LinePart(SpanKind.INDENT, styles.indent, ' '.repeat(hang)));
      }

      const room = width - line.columns;

      if (rest.columns <= room) {
        // Everything left fits: this is the last line, with no marker.
        line.#addParts(rest.takeAll());
        lines.push(line);
        break;
      }

      // More follows, so the line ends with the marker, which takes a
      // column of the room (when there is one to give).
      line.#addParts(rest.take((room >= 2) ? (room - 1) : room));
      line.#addPart(new LinePart(
        SpanKind.CONTINUATION, styles.continuation,
        AnsiRenderer.CONTINUATION_MARKER));
      lines.push(line);
    }

    return lines;
  }

  /**
   * Adds parts.
   *
   * @param {Array<LinePart>} parts The parts.
   */
  #addParts(parts) {
    for (const part of parts) {
      this.#addPart(part);
    }
  }

  /**
   * Adds a part, skipping one with no text. (A part of zero columns but
   * some text, such as a zero-width joiner on its own, is kept: it takes no
   * room but is still written.)
   *
   * @param {LinePart} part The part.
   */
  #addPart(part) {
    if (part.text !== '') {
      this.parts.push(part);
      this.columns += part.columns;
    }
  }

  static {
    Object.freeze(this);
  }
}
