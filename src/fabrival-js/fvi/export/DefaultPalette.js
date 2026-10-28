import { Palette, ValueParser } from '@this/fabrival';

/**
 * The palette `fvi` colors output with unless `--color-palette` overrides
 * it, defined as a record in the language's own syntax and read through the
 * same path as the option, so that the manual's `fvi.md` can state it
 * verbatim. Conservative: it reads on a light or a dark background, and the
 * same at every depth.
 */
export class DefaultPalette {
  //
  // Static members
  //

  /** @type {string} The palette record, as text. */
  static TEXT = `{
  key:     { bold: true, color: "blue" },
  string:  { color: "green" },
  integer: { color: "magenta" },
  float:   { color: "magenta" },
  literal: { color: "cyan" },
  name:    { color: "blue" },
  payload: { dim: true },
  symbol:  { bold: true, color: "cyan" },
  prefix:  { dim: true }
}`;

  /** @type {Palette} The palette. */
  static PALETTE =
    Palette.fromValue(ValueParser.parseOne(DefaultPalette.TEXT));

  static {
    Object.freeze(this);
  }
}
