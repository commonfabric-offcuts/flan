import { FabrivalArgumentError } from '@this/error';
import { Color, Palette, SpanKind, Style } from '@this/output';
import { ValueParser } from '@this/parser';

const parse = (text) => ValueParser.parseOne(text);

describe('Palette', () => {
  test('maps the names it is given, and leaves the rest unstyled', () => {
    const bold    = new Style({ bold: true });
    const palette = new Palette([['key', bold], ['string', null]]);

    expect(palette.styleFor(SpanKind.KEY)).toBe(bold);
    expect(palette.styleFor(SpanKind.STRING)).toBeNull();
    expect(palette.styleFor(SpanKind.INTEGER)).toBeNull();
    expect(palette.entries).toStrictEqual([['key', bold], ['string', null]]);
    expect(Object.isFrozen(palette)).toBe(true);
  });

  test('styles whitespace, indentation, and the right margin like any kind', () => {
    const bg  = new Style({ background: Color.WHITE });
    const pal = new Palette([
      ['whitespace', bg], ['indent', bg], ['rightMargin', null]
    ]);

    expect(pal.styleFor(SpanKind.WHITESPACE)).toBe(bg);
    expect(pal.styleFor(SpanKind.INDENT)).toBe(bg);
    expect(pal.styleFor(SpanKind.RIGHT_MARGIN)).toBeNull();
    expect(Palette.fromValue(parse('{ whitespace: { background: "red" } }'))
      .styleFor(SpanKind.WHITESPACE)?.background?.name).toBe('red');
  });

  test('checks its arguments', () => {
    const bold = new Style({ bold: true });

    expect(() => new Palette([['florp', bold]]))
      .toThrow('Unknown span kind: `florp`.');
    expect(() => new Palette([[SpanKind.KEY, bold]]))
      .toThrow(FabrivalArgumentError);
    expect(() => new Palette([['key', 'bold']]))
      .toThrow(FabrivalArgumentError);
    expect(() => new Palette([]).styleFor('key'))
      .toThrow(FabrivalArgumentError);
  });

  test('lays overrides over a base, name by name', () => {
    const bold  = new Style({ bold: true });
    const red   = new Style({ color: Color.RED });
    const base  = new Palette([['key', bold], ['string', red]]);
    const over  = new Palette([['string', null], ['name', red]]);
    const mixed = base.withOverrides(over);

    expect(mixed.styleFor(SpanKind.KEY)).toBe(bold);
    expect(mixed.styleFor(SpanKind.STRING)).toBeNull();
    expect(mixed.styleFor(SpanKind.NAME)).toBe(red);
    expect(base.styleFor(SpanKind.STRING)).toBe(red);
    expect(() => base.withOverrides(null)).toThrow(FabrivalArgumentError);
  });

  test('gives kinds not named the `default` style', () => {
    const red  = new Style({ color: Color.RED });
    const bold = new Style({ bold: true });
    const pal  = new Palette([['default', red], ['key', bold], ['name', null]]);

    expect(pal.styleFor(SpanKind.KEY)).toBe(bold);
    expect(pal.styleFor(SpanKind.NAME)).toBeNull();
    expect(pal.styleFor(SpanKind.PUNCTUATION)).toBe(red);
    expect(pal.styleFor(SpanKind.STRING)).toBe(red);
    expect(pal.styleFor(SpanKind.WHITESPACE)).toBe(red);
    expect(pal.styleFor(SpanKind.RIGHT_MARGIN)).toBe(red);
    expect(new Palette([]).styleFor(SpanKind.STRING)).toBeNull();
    expect(new Palette([['default', null]]).styleFor(SpanKind.STRING))
      .toBeNull();
    expect(Palette.DEFAULT_KEY).toBe('default');
  });

  test('an override replaces the `default` entry like any other', () => {
    const red  = new Style({ color: Color.RED });
    const bold = new Style({ bold: true });
    const base = new Palette([['default', red]]);
    const over = (o) => base.withOverrides(o).styleFor(SpanKind.STRING);

    expect(over(new Palette([]))).toBe(red);
    expect(over(new Palette([['default', bold]]))).toBe(bold);
    expect(over(new Palette([['default', null]]))).toBeNull();
    expect(new Palette([]).withOverrides(base).styleFor(SpanKind.STRING))
      .toBe(red);
  });

  test('reads the `default` key of a palette record', () => {
    const pal = Palette.fromValue(parse('{ default: { dim: true }, key: {} }'));

    expect(pal.styleFor(SpanKind.KEY)).toBeNull();
    expect(pal.styleFor(SpanKind.STRING)?.dim).toBe(true);
    expect(pal.entries.map(([name]) => name)).toStrictEqual(['default', 'key']);
    expect(Palette.fromValue(parse('{ default: {} }')).entries)
      .toStrictEqual([['default', null]]);
    expect(() => Palette.fromValue(parse('{ default: 1 }')))
      .toThrow(FabrivalArgumentError);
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
    expect(palette.entries.map(([name]) => name))
      .toStrictEqual(['float', 'key', 'string', 'symbol']);
  });

  test('rejects a malformed palette record, by message', () => {
    const bad = (text, message) => {
      expect(() => Palette.fromValue(parse(text))).toThrow(message);
    };

    bad('[1]', '`palette` must be of type `record`.');
    bad('{ florp: {} }', 'Unknown span kind: `florp`.');
    bad('{ key: { background: 1.5 } }', 'Invalid color: a value of type `float` is not a color.');
    bad('{ key: 1 }', '`style` must be of type `record`.');
    bad('{ key: { bold: 1 } }', '`bold` must be of type `boolean`.');
    bad('{ key: { dim: "yes" } }', '`dim` must be of type `boolean`.');
    bad('{ key: { florp: 1 } }', '`style` has unrecognized option `florp`.');
    bad('{ key: { color: "florp" } }', 'Invalid color: `"florp"` is neither a standard color name nor six hex digits.');
  });
});
