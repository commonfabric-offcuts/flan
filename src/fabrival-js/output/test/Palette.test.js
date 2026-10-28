import { FabrivalArgumentError } from '@this/error';
import { Color, Palette, SpanKind, Style } from '@this/output';
import { ValueParser } from '@this/parser';

const parse = (text) => ValueParser.parseOne(text);

describe('Palette', () => {
  test('maps the kinds it is given, and leaves the rest unstyled', () => {
    const bold    = new Style({ bold: true });
    const palette =
      new Palette([[SpanKind.KEY, bold], [SpanKind.STRING, null]]);

    expect(palette.styleFor(SpanKind.KEY)).toBe(bold);
    expect(palette.styleFor(SpanKind.STRING)).toBeNull();
    expect(palette.styleFor(SpanKind.INTEGER)).toBeNull();
    expect(palette.entries).toStrictEqual(
      [[SpanKind.KEY, bold], [SpanKind.STRING, null]]);
    expect(Object.isFrozen(palette)).toBe(true);
  });

  test('refuses to style whitespace, and checks its arguments', () => {
    const bold = new Style({ bold: true });

    expect(() => new Palette([[SpanKind.WHITESPACE, bold]]))
      .toThrow('Spans of kind `whitespace` cannot be styled.');
    expect(() => new Palette([['key', bold]])).toThrow(FabrivalArgumentError);
    expect(() => new Palette([[SpanKind.KEY, 'bold']]))
      .toThrow(FabrivalArgumentError);
    expect(() => new Palette([]).styleFor('key'))
      .toThrow(FabrivalArgumentError);
  });

  test('lays overrides over a base, kind by kind', () => {
    const bold  = new Style({ bold: true });
    const red   = new Style({ color: Color.RED });
    const base  = new Palette([[SpanKind.KEY, bold], [SpanKind.STRING, red]]);
    const over  = new Palette([[SpanKind.STRING, null], [SpanKind.NAME, red]]);
    const mixed = base.withOverrides(over);

    expect(mixed.styleFor(SpanKind.KEY)).toBe(bold);
    expect(mixed.styleFor(SpanKind.STRING)).toBeNull();
    expect(mixed.styleFor(SpanKind.NAME)).toBe(red);
    expect(base.styleFor(SpanKind.STRING)).toBe(red);
    expect(() => base.withOverrides(null)).toThrow(FabrivalArgumentError);
  });

  test('reads a palette record', () => {
    const palette = Palette.fromValue(parse(`{
      key:    { bold: true },
      string: { color: "red" },
      symbol: { bold: true, dim: true, color: 200 },
      float:  {}
    }`));

    expect(palette.styleFor(SpanKind.KEY)?.bold).toBe(true);
    expect(palette.styleFor(SpanKind.KEY)?.color).toBeNull();
    expect(palette.styleFor(SpanKind.STRING)?.color).toStrictEqual(Color.RED);
    expect(palette.styleFor(SpanKind.SYMBOL)?.dim).toBe(true);
    expect(palette.styleFor(SpanKind.SYMBOL)?.color?.index).toBe(200);
    expect(palette.styleFor(SpanKind.FLOAT)).toBeNull();
    expect(palette.styleFor(SpanKind.INTEGER)).toBeNull();
    expect(palette.entries.map(([k]) => k.name))
      .toStrictEqual(['float', 'key', 'string', 'symbol']);
  });

  test('rejects a malformed palette record, by message', () => {
    const bad = (text, message) => {
      expect(() => Palette.fromValue(parse(text))).toThrow(message);
    };

    bad('[1]', '`palette` must be of type `record`.');
    bad('{ florp: {} }', 'Unknown span kind: `florp`.');
    bad('{ whitespace: {} }', 'Spans of kind `whitespace` cannot be styled.');
    bad('{ key: 1 }', '`style` must be of type `record`.');
    bad('{ key: { bold: 1 } }', '`bold` must be of type `boolean`.');
    bad('{ key: { dim: "yes" } }', '`dim` must be of type `boolean`.');
    bad('{ key: { florp: 1 } }', '`style` has unrecognized option `florp`.');
    bad('{ key: { color: "florp" } }', 'Invalid color: `"florp"` is neither a standard color name nor six hex digits.');
  });
});
