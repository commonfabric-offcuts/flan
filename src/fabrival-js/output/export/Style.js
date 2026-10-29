import { FabrivalArgumentError } from '@this/error';

import { Color } from '#x/Color';

/**
 * How a span is styled: zero or more attributes (bold, dim), an optional
 * foreground color, and an optional background color. A style with none of
 * them is not a style; a palette says "unstyled" with `null` instead.
 */
export class Style {
  /** @type {boolean} Whether the text is bold. */
  #bold;

  /** @type {boolean} Whether the text is dim. */
  #dim;

  /**
   * @type {?Color} The foreground color, or `null` for the terminal's
   * default.
   */
  #color;

  /**
   * @type {?Color} The background color, or `null` for the terminal's
   * default.
   */
  #background;

  /**
   * Constructs an instance.
   *
   * @param {object} parts The parts: `bold` and `dim` (booleans, default
   *   `false`), `color` (the foreground, a {@link Color}, default `null`),
   *   and `background` (likewise). At least one of the four must be set.
   */
  constructor(parts) {
    const { bold = false, dim = false, color = null, background = null } =
      parts;

    if (typeof bold !== 'boolean') {
      throw FabrivalArgumentError.mustBe('bold', 'boolean');
    } else if (typeof dim !== 'boolean') {
      throw FabrivalArgumentError.mustBe('dim', 'boolean');
    } else if ((color !== null) && !(color instanceof Color)) {
      throw FabrivalArgumentError.mustBeOneOf('color', ['Color', 'null']);
    } else if ((background !== null) && !(background instanceof Color)) {
      throw FabrivalArgumentError.mustBeOneOf(
        'background', ['Color', 'null']);
    } else if (!bold && !dim && (color === null) && (background === null)) {
      throw FabrivalArgumentError.emptyStyle();
    }

    this.#bold       = bold;
    this.#dim        = dim;
    this.#color      = color;
    this.#background = background;
    Object.freeze(this);
  }

  /**
   * @returns {?Color} The background color, or `null` for the terminal's
   * default.
   */
  get background() {
    return this.#background;
  }

  /** @returns {boolean} Whether the text is bold. */
  get bold() {
    return this.#bold;
  }

  /**
   * @returns {?Color} The foreground color, or `null` for the terminal's
   * default.
   */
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
