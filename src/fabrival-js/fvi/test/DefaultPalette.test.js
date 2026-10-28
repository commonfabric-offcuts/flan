import { Palette, SpanKind, ValueParser } from '@this/fabrival';
import { DefaultPalette } from '@this/fvi';

describe('DefaultPalette', () => {
  test('is a record text that parses as a palette', () => {
    const value = ValueParser.parseOne(DefaultPalette.TEXT);

    expect(value.typeName).toBe('record');
    expect(Palette.fromValue(value).entries)
      .toStrictEqual(DefaultPalette.PALETTE.entries);
  });

  test('styles every kind except whitespace and punctuation', () => {
    const given = new Set(DefaultPalette.PALETTE.entries.map(([k]) => k));

    for (const kind of SpanKind.ALL) {
      const expectStyled = (kind !== SpanKind.WHITESPACE)
        && (kind !== SpanKind.PUNCTUATION);

      expect(given.has(kind)).toBe(expectStyled);
      expect(DefaultPalette.PALETTE.styleFor(kind) !== null)
        .toBe(expectStyled);
    }
  });

  test('is the scheme the manual states', () => {
    const style = (name) =>
      DefaultPalette.PALETTE.styleFor(SpanKind.forName(name));

    expect(style('key')?.bold).toBe(true);
    expect(style('key')?.color?.name).toBe('blue');
    expect(style('string')?.color?.name).toBe('green');
    expect(style('integer')?.color?.name).toBe('magenta');
    expect(style('float')?.color?.name).toBe('magenta');
    expect(style('literal')?.color?.name).toBe('cyan');
    expect(style('name')?.color?.name).toBe('blue');
    expect(style('payload')?.dim).toBe(true);
    expect(style('symbol')?.bold).toBe(true);
    expect(style('symbol')?.color?.name).toBe('cyan');
    expect(style('prefix')?.dim).toBe(true);
  });
});
