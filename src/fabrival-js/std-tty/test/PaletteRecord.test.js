import { Fval1Parser } from '@this/codec-fval1';
import { FabrivalArgError } from '@this/error';
import {
  DefaultPalette, DepthColor, Palette, PaletteRecord
} from '@this/std-tty';

const parse = (text) => Fval1Parser.parseOne(text);

describe('PaletteRecord.check()', () => {
  test.each`
    text
    ${'{}'}
    ${'{ int: { color: "red" } }'}
    ${'{ int: { color: { ansi16: "blue", rgb: "#5454b4" } }, key: null }'}
    ${'{ default: { bold: true, background: null } }'}
  `('accepts $text', ({ text }) => {
    const value = parse(text);

    expect(PaletteRecord.check(value)).toBe(value);
  });

  test.each(['light', 'dark'])('accepts the default `%s` palette', (mode) => {
    const value = DefaultPalette.recordForMode(mode);

    expect(PaletteRecord.check(value)).toBe(value);
  });

  test.each`
    text                                         | message
    ${'1'}                                       | ${/must be of type `record`/}
    ${'[]'}                                      | ${/must be of type `record`/}
    ${'{ bogus: {} }'}                           | ${/Unknown span kind: `bogus`/}
    ${'{ int: { color: "bogus" } }'}             | ${/Invalid color/}
    ${'{ int: { color: { ansi16: "#123456" } } }'} | ${/`ansi16` must be a standard color name/}
    ${'{ int: { bold: 1 } }'}                    | ${/bold/}
  `('rejects $text', ({ text, message }) => {
    expect(() => PaletteRecord.check(parse(text)))
      .toThrow(FabrivalArgError);
    expect(() => PaletteRecord.check(parse(text))).toThrow(message);
  });
});

describe('PaletteRecord.overlay()', () => {
  test.each`
    base                                           | overrides                                 | expected
    ${'{}'}                                        | ${'{}'}                                   | ${'{}'}
    ${'{ int: { color: "red" } }'}                 | ${'{}'}                                   | ${'{ int: { color: "red" } }'}
    ${'{}'}                                        | ${'{ int: { color: "red" } }'}            | ${'{ int: { color: "red" } }'}
    ${'{ int: { color: "red", bold: true } }'}     | ${'{ int: { color: "blue" } }'}           | ${'{ int: { color: "blue", bold: true } }'}
    ${'{ int: { color: "red", bold: true } }'}     | ${'{ int: { color: null } }'}             | ${'{ int: { bold: true } }'}
    ${'{ int: { color: "red" }, key: { dim: true } }'} | ${'{ key: null }'}                    | ${'{ int: { color: "red" } }'}
    ${'{ int: null }'}                             | ${'{ int: { dim: true } }'}               | ${'{ int: { dim: true } }'}
    ${'{ int: { background: null } }'}             | ${'{ int: { bold: true } }'}              | ${'{ int: { background: null, bold: true } }'}
    ${'{ int: { color: "red" } }'}                 | ${'{ int: { color: { ansi16: "blue", rgb: "#000080" } } }'} | ${'{ int: { color: { ansi16: "blue", rgb: "#000080" } } }'}
  `('lays $overrides over $base', ({ base, overrides, expected }) => {
    const got = PaletteRecord.overlay(parse(base), parse(overrides));

    expect(got.equals(parse(expected))).toBe(true);
  });

  const OVERRIDES = [
    '{ int: { color: "magenta", bold: null }, key: null }',
    '{ default: { background: "#202020" }, string: { color: { ansi16: "cyan", rgb: "#00a0a0" } } }',
    '{ boolean: { dim: true, color: null }, border: { background: "xterm240" } }'
  ];

  // Laying over and then resolving for a depth is what `fvi` does in the
  // other order: resolving each, then `Palette#withOverrides()`.
  for (const mode of ['light', 'dark']) {
    for (const depth of DepthColor.DEPTHS) {
      test.each(OVERRIDES)(`commutes with resolving, ${mode} at ${depth}: %s`, (text) => {
        const base      = DefaultPalette.recordForMode(mode);
        const overrides = parse(text);
        const viaRecord = Palette.fromValue(DepthColor.resolvePalette(
          PaletteRecord.overlay(base, overrides), depth));
        const viaFvi    = DefaultPalette.forMode(mode, depth).withOverrides(
          Palette.fromValue(DepthColor.resolvePalette(overrides, depth)));

        expect(viaRecord.toValue().equals(viaFvi.toValue())).toBe(true);
      });
    }
  }
});
