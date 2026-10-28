import { FabrivalArgumentError } from '@this/error';

import { Palette } from '#x/Palette';
import { Span } from '#x/Span';
import { Style } from '#x/Style';

/**
 * Renderer of spans to text with ANSI SGR styling, at one of three color
 * depths, by the rules the manual's `fvi.md` states: a styled span begins
 * with one SGR sequence (attributes, then color) and ends with the reset
 * sequence; an unstyled span is its text alone; spans are never merged.
 */
export class AnsiRenderer {
  /** @type {string} The depth, one of {@link AnsiRenderer.DEPTHS}. */
  #depth;

  /** @type {Palette} The palette. */
  #palette;

  /**
   * Constructs an instance.
   *
   * @param {string} depth The depth, one of {@link AnsiRenderer.DEPTHS}.
   * @param {Palette} palette The palette.
   */
  constructor(depth, palette) {
    if (!AnsiRenderer.DEPTHS.includes(depth)) {
      throw FabrivalArgumentError.unknownColorDepth(depth);
    } else if (!(palette instanceof Palette)) {
      throw FabrivalArgumentError.mustBe('palette', 'Palette');
    }

    this.#depth   = depth;
    this.#palette = palette;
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

  /**
   * Renders spans to text.
   *
   * @param {Iterable<Span>} spans The spans.
   * @returns {string} The text.
   */
  render(spans) {
    const parts = [];

    for (const span of spans) {
      if (!(span instanceof Span)) {
        throw FabrivalArgumentError.mustBe('spans', 'Iterable<Span>');
      }

      const style = this.#palette.styleFor(span.kind);

      if (style === null) {
        parts.push(span.text);
      } else {
        parts.push(this.sequenceFor(style), span.text, AnsiRenderer.RESET);
      }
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

    const color = style.color;

    if (color !== null) {
      switch (this.#depth) {
        case AnsiRenderer.DEPTH_16: {
          params.push(color.code16);
          break;
        }

        case AnsiRenderer.DEPTH_256: {
          params.push(38, 5, color.index);
          break;
        }

        case AnsiRenderer.DEPTH_RGB: {
          params.push(38, 2, ...color.rgbComponents);
          break;
        }
      }
    }

    return `${AnsiRenderer.#CSI}${params.join(';')}m`;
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

  /** @type {string} The control sequence introducer, `ESC [`. */
  static #CSI = '\x1b[';

  /** @type {string} The reset sequence, which ends every styled span. */
  static RESET = `${AnsiRenderer.#CSI}0m`;

  static {
    Object.freeze(this);
  }
}
