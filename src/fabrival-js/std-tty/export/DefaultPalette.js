import { Fval1Parser } from '@this/codec-fval1';
import { FabrivalArgError } from '@this/error';

import { DepthColor } from '#x/DepthColor';
import { Palette } from '#x/Palette';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/**
 * The palettes `fvi` colors output with, with any `paletteOverrides` of the
 * `--tty` option laid over them: one for each color mode, `light` for a light
 * terminal background and `dark` for a dark one. Each is defined as a record
 * in FVAL1, so that the manual's `fvi/fvi-tty.md` can state it verbatim. Its
 * colors are `fvi`'s own kind, which may give a color per depth
 * ({@link DepthColor}); {@link DefaultPalette.forMode} resolves them for the
 * depth in force, into a palette of the kind a renderer takes, in which each
 * color is exactly one.
 */
export class DefaultPalette {
  //
  // Static members
  //

  /** @type {string} The `light` palette record, as text. */
  static LIGHT_TEXT = `{
  default:      {},
  key:          { bold: true, color: "red" },
  string:       { color: "xterm28" },
  int:          { color: "blue" },
  float:        { color: "blue" },
  boolean:      { bold: true, color: { ansi16: "blue", rgb: "#5454b4" } },
  null:         { bold: true, color: { ansi16: "blue", rgb: "#5454b4" } },
  keyword:      { bold: true,
                color: { ansi16: "brightBlack", rgb: "#8c7458" } },
  type:         { bold: true, color: "xterm28" },
  blob:         { color: { ansi16: "magenta", rgb: "#a000a0" } },
  symbol:       { color: "xterm28" },
  prefix:       { bold: true,
                color: { ansi16: "brightBlack", rgb: "#8c7458" } },
  continuation: { dim: true, color: "yellow" }
}`;

  /** @type {string} The `dark` palette record, as text. */
  static DARK_TEXT = `{
  default:      {},
  key:          { bold: true, color: { ansi16: "red", rgb: "#ee4444" } },
  string:       { color: "green" },
  int:          { color: { ansi16: "brightBlue", rgb: "#8484e0" } },
  float:        { color: { ansi16: "brightBlue", rgb: "#8484e0" } },
  boolean:      { bold: true, color: { ansi16: "brightBlue", rgb: "#8484e0" } },
  null:         { bold: true, color: { ansi16: "brightBlue", rgb: "#8484e0" } },
  keyword:      { bold: true,
                color: { ansi16: "brightBlack", rgb: "#a89060" } },
  type:         { bold: true, color: "green" },
  blob:         { color: { ansi16: "brightMagenta", rgb: "#e070e0" } },
  symbol:       { color: "green" },
  prefix:       { bold: true,
                color: { ansi16: "brightBlack", rgb: "#a89060" } },
  continuation: { dim: true, color: "yellow" }
}`;

  /** @type {BaseFabricValue} The `light` palette record. */
  static LIGHT = Fval1Parser.parseOne(DefaultPalette.LIGHT_TEXT);

  /** @type {BaseFabricValue} The `dark` palette record. */
  static DARK = Fval1Parser.parseOne(DefaultPalette.DARK_TEXT);

  /**
   * Gets the palette for a color mode at a depth: the mode's palette record
   * with each color resolved to the one color it is at the depth.
   *
   * @param {string} mode The mode, `light` or `dark`.
   * @param {string} depth The depth, one of `DepthColor.DEPTHS`.
   * @returns {Palette} The palette.
   */
  static forMode(mode, depth) {
    return Palette.fromValue(
      DepthColor.resolvePalette(DefaultPalette.recordForMode(mode), depth));
  }

  /**
   * Gets the palette record for a color mode, as defined: its colors are
   * not resolved for a depth.
   *
   * @param {string} mode The mode, `light` or `dark`.
   * @returns {BaseFabricValue} The palette record.
   */
  static recordForMode(mode) {
    switch (mode) {
      case 'light': {
        return DefaultPalette.LIGHT;
      }

      case 'dark': {
        return DefaultPalette.DARK;
      }

      default: {
        throw FabrivalArgError.mustBeOneOf('mode', ['light', 'dark']);
      }
    }
  }

  static {
    Object.freeze(this);
  }
}
