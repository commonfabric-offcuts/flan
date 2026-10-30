import { FabrivalArgumentError, Palette, SpanKind, Style, ValueParser }
  from '@this/fabrival';
import { DefaultPalette } from '@this/fvi';

const MODES = ['light', 'dark'];

const textOf = (mode) =>
  (mode === 'light') ? DefaultPalette.LIGHT_TEXT : DefaultPalette.DARK_TEXT;

describe('DefaultPalette', () => {
  test.each(MODES)('the %s palette is a record text that parses as a palette',
    (mode) => {
      const value   = ValueParser.parseOne(textOf(mode));
      const palette = DefaultPalette.forMode(mode);

      expect(value.typeName).toBe('record');
      expect(Palette.fromValue(value).entries).toStrictEqual(palette.entries);
      expect(palette.entries).toContainEqual(['default', Style.EMPTY]);
      expect(palette).toBe((mode === 'light')
        ? DefaultPalette.LIGHT
        : DefaultPalette.DARK);
    });

  test.each(MODES)('the %s palette styles every kind but the ones left to `default`',
    (mode) => {
      const palette  = DefaultPalette.forMode(mode);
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

    expect(kindsOf(DefaultPalette.DARK))
      .toStrictEqual(kindsOf(DefaultPalette.LIGHT));
  });

  test('the light palette is the scheme the manual states', () => {
    const style = (name) =>
      DefaultPalette.LIGHT.styleFor(SpanKind.forName(name));

    expect(style('key')?.bold).toBe(true);
    expect(style('key')?.color?.name).toBe('blue');
    expect(style('string')?.color?.name).toBe('green');
    expect(style('integer')?.color?.name).toBe('red');
    expect(style('float')?.color?.name).toBe('red');
    expect(style('boolean')?.color?.name).toBe('red');
    expect(style('null')?.color?.name).toBe('red');
    expect(style('keyword')?.bold).toBe(true);
    expect(style('keyword')?.dim).toBe(true);
    expect(style('keyword')?.color).toBeNull();
    expect(style('type')?.bold).toBe(true);
    expect(style('type')?.color?.name).toBe('blue');
    expect(style('payload')?.color?.name).toBe('magenta');
    expect(style('symbol')?.color?.name).toBe('green');
    expect(style('prefix')?.bold).toBe(true);
    expect(style('prefix')?.dim).toBe(true);
  });

  test('the dark palette is the scheme the manual states', () => {
    const style = (name) =>
      DefaultPalette.DARK.styleFor(SpanKind.forName(name));

    expect(style('key')?.bold).toBe(true);
    expect(style('key')?.color?.name).toBe('brightBlue');
    expect(style('string')?.color?.name).toBe('green');
    expect(style('integer')?.color?.name).toBe('brightRed');
    expect(style('float')?.color?.name).toBe('brightRed');
    expect(style('boolean')?.color?.name).toBe('brightRed');
    expect(style('null')?.color?.name).toBe('brightRed');
    expect(style('keyword')?.bold).toBe(true);
    expect(style('keyword')?.dim).toBe(true);
    expect(style('keyword')?.color).toBeNull();
    expect(style('type')?.bold).toBe(true);
    expect(style('type')?.color?.name).toBe('brightBlue');
    expect(style('payload')?.color?.name).toBe('magenta');
    expect(style('symbol')?.color?.name).toBe('green');
    expect(style('prefix')?.bold).toBe(true);
    expect(style('prefix')?.dim).toBe(true);
  });

  test('rejects an unknown mode', () => {
    expect(() => DefaultPalette.forMode('auto')).toThrow(FabrivalArgumentError);
    expect(() => DefaultPalette.forMode('')).toThrow(FabrivalArgumentError);
  });
});
