import { Fval1Parser } from '@this/codec-fval1';
import { FabrivalArgumentError } from '@this/error';
import { Palette } from '@this/output';

/**
 * The palettes `fvi` colors output with unless `--tty-color-palette` overrides
 * them: one for each color mode, `light` for a light terminal background and
 * `dark` for a dark one. Each is defined as a record in FVAL1 and read through
 * the same path as the option, so that the manual's `fvi/fvi-tty.md` can state
 * it verbatim.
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

  /** @type {Palette} The `light` palette. */
  static LIGHT =
    Palette.fromValue(Fval1Parser.parseOne(DefaultPalette.LIGHT_TEXT));

  /** @type {Palette} The `dark` palette. */
  static DARK =
    Palette.fromValue(Fval1Parser.parseOne(DefaultPalette.DARK_TEXT));

  /**
   * Gets the palette for a color mode.
   *
   * @param {string} mode The mode, `light` or `dark`.
   * @returns {Palette} The palette.
   */
  static forMode(mode) {
    switch (mode) {
      case 'light': {
        return DefaultPalette.LIGHT;
      }

      case 'dark': {
        return DefaultPalette.DARK;
      }

      default: {
        throw FabrivalArgumentError.mustBeOneOf('mode', ['light', 'dark']);
      }
    }
  }

  static {
    Object.freeze(this);
  }
}
