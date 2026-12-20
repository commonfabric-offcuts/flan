/**
 * The xterm color table: the 256 indexed colors as `#rrggbb`, laid out as
 * xterm's 256-color extension defines them (its `256colres.pl`): the sixteen
 * system colors, a 6x6x6 cube, and a 24-step gray ramp. Runtime-neutral.
 */
export class XtermColors {
  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} The sixteen standard colors: xterm's
   * default `color0` through `color15` (its `XTerm-col.ad`), at the values
   * X11's `rgb.txt` gives those names.
   */
  static #STANDARD = Object.freeze([
    '#000000', '#cd0000', '#00cd00', '#cdcd00',
    '#0000ee', '#cd00cd', '#00cdcd', '#e5e5e5',
    '#7f7f7f', '#ff0000', '#00ff00', '#ffff00',
    '#5c5cff', '#ff00ff', '#00ffff', '#ffffff'
  ]);

  /** @type {ReadonlyArray<number>} The levels of the 6x6x6 cube. */
  static #CUBE_LEVELS = Object.freeze([0, 95, 135, 175, 215, 255]);

  /**
   * Gets an indexed color.
   *
   * @param {number} index The index, `0` through `255`.
   * @returns {string} The color, as `#rrggbb`.
   */
  static at(index) {
    if (!Number.isInteger(index) || (index < 0) || (index > 255)) {
      throw new Error(`Bad color index: ${index}`);
    } else if (index < 16) {
      return XtermColors.#STANDARD[index];
    } else if (index < 232) {
      const i = index - 16;
      const levels = XtermColors.#CUBE_LEVELS;
      return XtermColors.hex(
        levels[Math.floor(i / 36)], levels[Math.floor(i / 6) % 6],
        levels[i % 6]);
    } else {
      const v = 8 + (10 * (index - 232));
      return XtermColors.hex(v, v, v);
    }
  }

  /**
   * Formats components as `#rrggbb`.
   *
   * @param {number} r Red.
   * @param {number} g Green.
   * @param {number} b Blue.
   * @returns {string} The color.
   */
  static hex(r, g, b) {
    return '#' + [r, g, b]
      .map((n) => n.toString(16).padStart(2, '0')).join('');
  }

  static {
    Object.freeze(this);
  }
}
