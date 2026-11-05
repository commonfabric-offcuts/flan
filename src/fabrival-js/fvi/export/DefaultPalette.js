import { FabrivalArgumentError, Fval1Parser, Palette } from '@this/fabrival';

/**
 * The palettes `fvi` colors output with unless `--tty-color-palette` overrides
 * them: one for each color mode, `light` for a light terminal background and
 * `dark` for a dark one. Each is defined as a record in the language's own
 * syntax and read through the same path as the option, so that the manual's
 * `fvi-tty.md` can state it verbatim.
 */
export class DefaultPalette {
  //
  // Static members
  //

  /** @type {string} The `light` palette record, as text. */
  static LIGHT_TEXT = `{
  default:      {},
  key:          { bold: true, color: "blue" },
  string:       { color: "xterm28" },
  integer:      { color: "red" },
  float:        { color: "red" },
  boolean:      { color: "red" },
  null:         { color: "red" },
  keyword:      { bold: true, dim: true },
  type:         { color: "xterm28" },
  bytes:        { color: "magenta" },
  symbol:       { color: "xterm28" },
  prefix:       { bold: true, dim: true },
  continuation: { dim: true, color: "yellow" }
}`;

  /** @type {string} The `dark` palette record, as text. */
  static DARK_TEXT = `{
  default:      {},
  key:          { bold: true, color: "brightBlue" },
  string:       { color: "green" },
  integer:      { color: { ansi16: "red", rgb: "#ee4444" } },
  float:        { color: { ansi16: "red", rgb: "#ee4444" } },
  boolean:      { color: { ansi16: "red", rgb: "#ee4444" } },
  null:         { color: { ansi16: "red", rgb: "#ee4444" } },
  keyword:      { bold: true, dim: true },
  type:         { color: "green" },
  bytes:        { color: "magenta" },
  symbol:       { color: "green" },
  prefix:       { bold: true, dim: true },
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
