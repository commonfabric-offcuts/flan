import { SpanKind } from '@this/output';

import { RenderedLine } from '#p/RenderedLine';

/** @typedef {import('#x/AnsiRenderer').AnsiRenderer} AnsiRenderer */
/** @typedef {import('#x/Palette').Palette} Palette */
/** @typedef {import('#x/Style').Style} Style */

/**
 * One rendering by an `AnsiRenderer`, made a line at a time: the text of each
 * span goes into the line in progress as it arrives, and when the line ends,
 * we wrap it, render its pieces (with the right margin and the border, if
 * any), and pass the result on to a function, followed by the line end, since
 * another line follows. The top border goes out before the first line, and
 * the last line and the bottom border when the rendering ends. This is the
 * renderer's one rendering path: `AnsiRenderer.render()` runs one to its end
 * over a whole value's spans and joins what it passes on, and `AnsiPassSink`
 * runs one as a writer makes the text. An instance is the state of one
 * rendering.
 */
export class AnsiRendering {
  /** @type {AnsiRenderer} The renderer, for its SGR sequences. */
  #renderer;

  /** @type {Palette} The renderer's palette. */
  #palette;

  /**
   * @type {number} The output width, in columns, or
   * `AnsiRenderer.UNLIMITED_WIDTH`.
   */
  #width;

  /**
   * @type {?Style} The style of the border, if there is one (possibly
   * empty), or `null` if there is none.
   */
  #border;

  /** @type {Style} The style of the right margin. */
  #margin;

  /**
   * @type {boolean} Whether each line is padded through the content width:
   * with a border, or with a right margin that has a background, and never
   * at an unlimited width.
   */
  #padded;

  /** @type {number} The content width: the output width, less a border. */
  #inner;

  /**
   * @type {{ continuation: Style, indent: Style, marker: string,
   * minRoom: number }} How lines are wrapped, for `RenderedLine.wrapped()`.
   */
  #wrap;

  /** @type {(text: string) => void} Where the rendered text goes. */
  #write;

  /** @type {RenderedLine} The line in progress. */
  #line = new RenderedLine();

  /**
   * @type {boolean} Whether anything has been added yet: a rendering of nothing
   * has no text at all, not even a border.
   */
  #started = false;

  /**
   * Constructs an instance, the state of one rendering.
   *
   * @param {AnsiRenderer} renderer The renderer whose rendering this is.
   * @param {(text: string) => void} write Function that takes the rendered
   *   text, a piece at a time.
   */
  constructor(renderer, write) {
    const palette = renderer.palette;
    const border  = palette.has(SpanKind.BORDER.name)
      ? palette.styleFor(SpanKind.BORDER)
      : null;
    const margin  = palette.styleFor(SpanKind.RIGHT_MARGIN);

    this.#renderer = renderer;
    this.#palette  = palette;
    this.#width    = renderer.width;
    this.#border   = border;
    this.#margin   = margin;
    this.#padded   = Number.isFinite(renderer.width)
      && ((border !== null) || (margin.background !== null));
    this.#inner    = (border === null) ? renderer.width : (renderer.width - 2);
    this.#wrap     = {
      continuation: palette.styleFor(SpanKind.CONTINUATION),
      indent:       palette.styleFor(SpanKind.INDENT),
      marker:       AnsiRendering.CONTINUATION_MARKER,
      minRoom:      AnsiRendering.HANGING_INDENT_MIN_ROOM
    };
    this.#write    = write;
  }

  //
  // Instance members
  //

  /**
   * Adds the text of a span to the line in progress. The text never contains
   * a newline; a line end is {@link #newline}.
   *
   * @param {SpanKind} kind The span's kind.
   * @param {string} text The text.
   */
  add(kind, text) {
    this.#start();
    this.#line.add(kind, this.#palette.styleFor(kind), text);
  }

  /**
   * Ends the rendering: passes on the last line and, if there is a border,
   * the bottom border. Passes on nothing if nothing was added.
   */
  end() {
    if (!this.#started) {
      return;
    }

    const border = this.#border;

    this.#writeLine();

    if (border !== null) {
      this.#write(AnsiRendering.#NEWLINE);
      this.#write(this.#spaces(border, this.#width));
    }
  }

  /**
   * Ends the line in progress: passes it on, rendered, followed by the line
   * end, and starts the next.
   */
  newline() {
    this.#start();
    this.#writeLine();
    this.#write(AnsiRendering.#NEWLINE);
    this.#line = new RenderedLine();
  }

  /**
   * Renders the line in progress and passes it on: wraps it at the content
   * width, and renders each piece, with its padding and border, separated by
   * line ends, with no final line end. The rendered text is passed on a part
   * at a time, not joined, so that a long line costs no copy of its text and
   * makes no string longer than its longest part and the part's style
   * sequences.
   */
  #writeLine() {
    const renderer = this.#renderer;
    const border   = this.#border;
    const inner    = this.#inner;
    const write    = this.#write;
    let   first    = true;

    for (const line of this.#line.wrapped(inner, this.#wrap)) {
      const shortfall = inner - line.columns;

      if (!first) {
        write(AnsiRendering.#NEWLINE);
      }

      first = false;

      if (border !== null) {
        write(this.#spaces(border, 1));
      }

      for (const { style, text } of line.parts) {
        if (style.isEmpty) {
          write(text);
        } else {
          write(renderer.sequenceFor(style));
          write(text);
          write(AnsiRendering.RESET);
        }
      }

      if (this.#padded && (shortfall > 0)) {
        write(this.#spaces(this.#margin, shortfall));
      }

      if (border !== null) {
        write(this.#spaces(border, 1));
      }
    }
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
      : `${this.#renderer.sequenceFor(style)}${spaces}${AnsiRendering.RESET}`;
  }

  /**
   * Notes that something has been added, and on the first addition, passes
   * on the top border, if there is a border.
   */
  #start() {
    if (this.#started) {
      return;
    }

    this.#started = true;

    if (this.#border !== null) {
      this.#write(
        `${this.#spaces(this.#border, this.#width)}${AnsiRendering.#NEWLINE}`);
    }
  }

  //
  // Static members
  //

  /** @type {string} The continuation marker, which ends a continued piece. */
  static CONTINUATION_MARKER = '\\';

  /**
   * @type {number} The fewest columns a continuation piece may be left with
   * after a hanging indent; with fewer, the piece starts flush left instead.
   */
  static HANGING_INDENT_MIN_ROOM = 20;

  /** @type {string} The reset sequence, which ends every styled span. */
  static RESET = '\x1b[0m';

  /** @type {string} The newline, which ends a line. */
  static #NEWLINE = '\n';

  static {
    Object.freeze(this);
  }
}
