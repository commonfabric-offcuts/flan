import { Fval1Parser } from '@this/codec-fval1';
import { FabrivalArgError } from '@this/error';
import { SpanKind } from '@this/output';
import {
  DefaultPalette, DepthColor, Palette, Style
} from '@this/std-tty';

const MODES = ['light', 'dark'];

const textOf = (mode) =>
  (mode === 'light') ? DefaultPalette.LIGHT_TEXT : DefaultPalette.DARK_TEXT;

describe('DefaultPalette', () => {
  test.each(MODES)('the %s palette is a record text, resolved for a depth into a palette',
    (mode) => {
      const value = Fval1Parser.parseOne(textOf(mode));

      expect(value.typeName).toBe('record');
      expect(DefaultPalette.recordForMode(mode).equals(value)).toBe(true);
      expect(DefaultPalette.recordForMode(mode)).toBe((mode === 'light')
        ? DefaultPalette.LIGHT
        : DefaultPalette.DARK);

      for (const depth of DepthColor.DEPTHS) {
        const palette = DefaultPalette.forMode(mode, depth);

        expect(palette).toBeInstanceOf(Palette);
        expect(palette.entries).toStrictEqual(Palette.fromValue(
          DepthColor.resolvePalette(value, depth)).entries);
        expect(palette.entries).toContainEqual(['default', Style.EMPTY]);
      }
    });

  test.each(MODES)('every color of the %s palette is the one color of the depth',
    (mode) => {
      for (const depth of DepthColor.DEPTHS) {
        const palette = DefaultPalette.forMode(mode, depth);
        const colors  = palette.entries
          .flatMap(([name_unused, style]) => [style?.color, style?.background])
          .filter((color) => (color !== null) && (color !== undefined));

        expect(colors.length).toBeGreaterThan(5);
        expect(colors.every((color) => color.form === depth)).toBe(true);
      }
    });

  test('resolves a color given per depth, and derives one given at one', () => {
    const colorOf = (mode, depth, kind) => {
      return DefaultPalette.forMode(mode, depth).styleFor(kind).color
        ?.toValue().value;
    };

    // `{ ansi16: "blue", rgb: "#5454b4" }`.
    expect(colorOf('light', 'ansi16', SpanKind.BOOLEAN)).toBe('blue');
    expect(colorOf('light', 'rgb', SpanKind.BOOLEAN)).toBe('#5454b4');
    expect(colorOf('light', 'xterm256', SpanKind.BOOLEAN)).toBe('xterm61');
    // `"xterm28"`.
    expect(colorOf('light', 'xterm256', SpanKind.STRING)).toBe('xterm28');
    expect(colorOf('light', 'rgb', SpanKind.STRING)).toBe('#008700');
    expect(colorOf('light', 'ansi16', SpanKind.STRING)).toBe('green');
    // `"red"`.
    expect(colorOf('light', 'ansi16', SpanKind.KEY)).toBe('red');
    expect(colorOf('light', 'xterm256', SpanKind.KEY)).toBe('xterm1');
    expect(colorOf('light', 'rgb', SpanKind.KEY)).toBe('#cd0000');
  });

  test.each(MODES)('the %s palette styles every kind but the ones left to `default`',
    (mode) => {
      const palette  = DefaultPalette.forMode(mode, 'ansi16');
      const given    = new Set(palette.entries.map(([name]) => name));
      const toDefault = [
        SpanKind.PUNCTUATION, SpanKind.DELIMITER, SpanKind.WHITESPACE,
        SpanKind.INDENT, SpanKind.RIGHT_MARGIN, SpanKind.BORDER
      ];

      for (const kind of SpanKind.ALL) {
        const expectStyled = !toDefault.includes(kind);

        expect(given.has(kind.name)).toBe(expectStyled);
        expect(!palette.styleFor(kind).isEmpty).toBe(expectStyled);
      }
    });

  test('the two palettes style the same kinds', () => {
    const kindsOf = (palette) => palette.entries.map(([name]) => name).sort();

    expect(kindsOf(DefaultPalette.forMode('dark', 'rgb')))
      .toStrictEqual(kindsOf(DefaultPalette.forMode('light', 'rgb')));
  });

  test('throws an argument error for an unknown mode or depth', () => {
    expect(() => DefaultPalette.forMode('auto', 'rgb'))
      .toThrow(FabrivalArgError);
    expect(() => DefaultPalette.forMode('', 'rgb'))
      .toThrow(FabrivalArgError);
    expect(() => DefaultPalette.forMode('light', 'auto'))
      .toThrow(FabrivalArgError);
    expect(() => DefaultPalette.recordForMode('auto'))
      .toThrow(FabrivalArgError);
  });
});
