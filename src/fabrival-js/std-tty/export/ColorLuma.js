import { FabrivalArgError } from '@this/error';

import { DepthColor } from '#x/DepthColor';

/**
 * The judgment of a background color as light or dark, by its luma: which
 * of the two default palettes (`DefaultPalette`) suits a terminal of
 * that background, its color mode. The luma is `0.299 R + 0.587 G + 0.114 B`
 * (the ITU-R BT.601 coefficients) on components 0 through 255, computed in
 * integers scaled by 1000 so that the comparison is exact; a color whose
 * luma is at least {@link ColorLuma.LIGHT_LUMA} is light.
 */
export class ColorLuma {
  //
  // Static members
  //

  /** @type {string} Mode: for a light background. */
  static LIGHT = 'light';

  /** @type {string} Mode: for a dark background. */
  static DARK = 'dark';

  /** @type {ReadonlyArray<string>} The two modes. */
  static MODES = Object.freeze([ColorLuma.LIGHT, ColorLuma.DARK]);

  /**
   * @type {number} The luma (0 through 255) at or above which a background
   * is light.
   */
  static LIGHT_LUMA = 128;

  /**
   * Judges the mode for a background color given as components.
   *
   * @param {{ r: number, g: number, b: number }} color The color, each
   *   component an integer 0 through 255.
   * @returns {string} The mode, {@link ColorLuma.LIGHT} or
   *   {@link ColorLuma.DARK}.
   */
  static modeOf(color) {
    const r = ColorLuma.#checkComponent('r', color.r);
    const g = ColorLuma.#checkComponent('g', color.g);
    const b = ColorLuma.#checkComponent('b', color.b);
    const luma1000 = (299 * r) + (587 * g) + (114 * b);

    return (luma1000 >= (ColorLuma.LIGHT_LUMA * 1000))
      ? ColorLuma.LIGHT
      : ColorLuma.DARK;
  }

  /**
   * Judges the mode for a background color given as a palette record gives
   * a color ({@link DepthColor.fromValue}): one color in any form, or a
   * record of colors per depth; a standard color or an index is judged by
   * its xterm RGB value, and a record by its RGB value, given or derived.
   *
   * @param {*} value The color, a `FabricValue`.
   * @returns {string} The mode, {@link ColorLuma.LIGHT} or
   *   {@link ColorLuma.DARK}.
   * @throws {FabrivalArgError} Thrown if the value is not a color.
   */
  static modeOfValue(value) {
    return ColorLuma.modeOf(DepthColor.fromValue(value).components);
  }

  /**
   * Checks a color component.
   *
   * @param {string} name The component name, for the error.
   * @param {number} value The value.
   * @returns {number} `value`, if it is an integer 0 through 255.
   */
  static #checkComponent(name, value) {
    if (!Number.isInteger(value) || (value < 0) || (value > 255)) {
      throw FabrivalArgError.mustBe(`color.${name}`, 'integer 0..255');
    }

    return value;
  }

  static {
    Object.freeze(this);
  }
}
