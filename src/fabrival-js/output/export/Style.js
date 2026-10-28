import { FabrivalArgumentError } from '@this/error';

import { Color } from '#x/Color';

/**
 * How a span is styled: zero or more attributes (bold, dim) and an optional
 * color. A style with neither is not a style; a palette says "unstyled" with
 * `null` instead.
 */
export class Style {
  /** @type {boolean} Whether the text is bold. */
  #bold;

  /** @type {boolean} Whether the text is dim. */
  #dim;

  /** @type {?Color} The color, or `null` for the terminal's default. */
  #color;

  /**
   * Constructs an instance.
   *
   * @param {object} parts The parts: `bold` and `dim` (booleans, default
   *   `false`) and `color` (a {@link Color}, default `null`). At least one
   *   of the three must be set.
   */
  constructor(parts) {
    const { bold = false, dim = false, color = null } = parts;

    if (typeof bold !== 'boolean') {
      throw FabrivalArgumentError.mustBe('bold', 'boolean');
    } else if (typeof dim !== 'boolean') {
      throw FabrivalArgumentError.mustBe('dim', 'boolean');
    } else if ((color !== null) && !(color instanceof Color)) {
      throw FabrivalArgumentError.mustBeOneOf('color', ['Color', 'null']);
    } else if (!bold && !dim && (color === null)) {
      throw FabrivalArgumentError.emptyStyle();
    }

    this.#bold  = bold;
    this.#dim   = dim;
    this.#color = color;
    Object.freeze(this);
  }

  /** @returns {boolean} Whether the text is bold. */
  get bold() {
    return this.#bold;
  }

  /** @returns {?Color} The color, or `null` for the terminal's default. */
  get color() {
    return this.#color;
  }

  /** @returns {boolean} Whether the text is dim. */
  get dim() {
    return this.#dim;
  }

  //
  // Static members
  //

  static {
    Object.freeze(this);
  }
}
