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
 * padded with spaces through the output width, as a span of that kind.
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
    const parts  = [];
    const margin = this.#marginStyle();
    let   column = 0;
    let   any    = false;

    for (const span of spans) {
      if (!(span instanceof Span)) {
        throw FabrivalArgumentError.mustBe('spans', 'Iterable<Span>');
      }

      any = true;

      if (span.text === AnsiRenderer.#NEWLINE) {
        this.#pad(parts, column, margin);
        parts.push(AnsiRenderer.#NEWLINE);
        column = 0;
        continue;
      }

      const style = this.#palette.styleFor(span.kind);

      if (style === null) {
        parts.push(span.text);
      } else {
        parts.push(this.sequenceFor(style), span.text, AnsiRenderer.RESET);
      }

      column += AnsiRenderer.#columnsOf(span.text);
    }

    if (any) {
      this.#pad(parts, column, margin);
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
      case AnsiRenderer.DEPTH_16: {
        return [foreground ? color.code16 : color.backgroundCode16];
      }

      case AnsiRenderer.DEPTH_256: {
        return [foreground ? 38 : 48, 5, color.index];
      }

      default: {
        return [foreground ? 38 : 48, 2, ...color.rgbComponents];
      }
    }
  }

  /**
   * Gets the style to pad lines with, if any: the palette's style for the
   * right margin, when it has a background.
   *
   * @returns {?Style} The style, or `null` if lines are not padded.
   */
  #marginStyle() {
    const style = this.#palette.styleFor(SpanKind.RIGHT_MARGIN);

    return ((style !== null) && (style.background !== null)) ? style : null;
  }

  /**
   * Pads the current line through the width, if lines are padded and the
   * line is short of it.
   *
   * @param {Array<string>} parts The output so far, to append to.
   * @param {number} column The current column.
   * @param {?Style} margin The style to pad with, or `null` if lines are not
   *   padded.
   */
  #pad(parts, column, margin) {
    if ((margin === null) || (column >= this.#width)) {
      return;
    }

    parts.push(
      this.sequenceFor(margin),
      ' '.repeat(this.#width - column),
      AnsiRenderer.RESET);
  }

  //
  // Static members
  //

  /** @type {string} Depth name: the sixteen standard colors. */
  static DEPTH_16 = '16';

  /** @type {string} Depth name: the 256-color palette. */
  static DEPTH_256 = '256';

  /** @type {string} Depth name: 24-bit RGB. */
  static DEPTH_RGB = 'rgb';

  /** @type {ReadonlyArray<string>} All the depth names. */
  static DEPTHS = Object.freeze([
    AnsiRenderer.DEPTH_16, AnsiRenderer.DEPTH_256, AnsiRenderer.DEPTH_RGB
  ]);

  /** @type {number} The output width when none is given. */
  static DEFAULT_WIDTH = 80;

  /** @type {string} The control sequence introducer, `ESC [`. */
  static #CSI = '\x1b[';

  /** @type {string} The newline, which a span holds only on its own. */
  static #NEWLINE = '\n';

  /** @type {string} The reset sequence, which ends every styled span. */
  static RESET = `${AnsiRenderer.#CSI}0m`;

  /**
   * Counts the columns of text: its code points, which stands in for the
   * display width.
   *
   * @param {string} text The text.
   * @returns {number} The count.
   */
  static #columnsOf(text) {
    let count = 0;

    for (const _unused of text) {
      count++;
    }

    return count;
  }

  static {
    Object.freeze(this);
  }
}
