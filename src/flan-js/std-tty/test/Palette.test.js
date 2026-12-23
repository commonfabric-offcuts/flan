import { Fval1Parser } from '@this/codec-fval1';
import { FlanArgError } from '@this/error';
import { SpanKind } from '@this/output';
import { Color, Palette, Style } from '@this/std-tty';

/**
 * Gets a member of a record value which has it.
 *
 * @param {*} record The record.
 * @param {string} key The key.
 * @returns {*} The member.
 */
const member = (record, key) => record.getElseNull(key);

const parse = (text) => Fval1Parser.parseOne(text);

describe('Palette', () => {
  test('maps the names it is given, and leaves the rest empty', () => {
    const bold    = new Style({ bold: true });
    const palette = new Palette([['key', bold], ['string', Style.EMPTY]]);

    expect(palette.styleFor(SpanKind.KEY)).toStrictEqual(bold);
    expect(palette.styleFor(SpanKind.STRING).isEmpty).toBe(true);
    expect(palette.styleFor(SpanKind.INT).isEmpty).toBe(true);
    expect(palette.entries)
      .toStrictEqual([['key', bold], ['string', Style.EMPTY]]);
    expect(Object.isFrozen(palette)).toBe(true);
  });

  test('styles whitespace, indentation, and the right margin like any kind', () => {
    const bg  = new Style({ background: Color.WHITE });
    const pal = new Palette([
      ['whitespace', bg], ['indent', bg], ['rightMargin', Style.EMPTY]
    ]);

    expect(pal.styleFor(SpanKind.WHITESPACE)).toStrictEqual(bg);
    expect(pal.styleFor(SpanKind.INDENT)).toStrictEqual(bg);
    expect(pal.styleFor(SpanKind.RIGHT_MARGIN).isEmpty).toBe(true);
    expect(Palette.fromValue(parse('{ whitespace: { background: "red" } }'))
      .styleFor(SpanKind.WHITESPACE).background?.name).toBe('red');
  });

  test('checks its arguments', () => {
    const bold = new Style({ bold: true });

    expect(() => new Palette([['florp', bold]]))
      .toThrow('Unknown span kind: `florp`.');
    // @ts-expect-error: a `SpanKind` for a kind name, on purpose
    expect(() => new Palette([[SpanKind.KEY, bold]]))
      .toThrow(FlanArgError);
    // @ts-expect-error: a string for a style, on purpose
    expect(() => new Palette([['key', 'bold']]))
      .toThrow(FlanArgError);
    // @ts-expect-error: `undefined` for a style, on purpose
    expect(() => new Palette([['key', undefined]]))
      .toThrow(FlanArgError);
    // @ts-expect-error: a string for a `SpanKind`, on purpose
    expect(() => new Palette([]).styleFor('key'))
      .toThrow(FlanArgError);
  });

  test('lays overrides over a base, name by name and property by property', () => {
    const bold  = new Style({ bold: true });
    const red   = new Style({ color: Color.RED });
    const onWh  = new Style({ background: Color.WHITE });
    const base  = new Palette([['key', bold], ['string', red]]);
    const over  = new Palette([
      ['string', onWh], ['type', red], ['key', new Style({ bold: null })]
    ]);
    const mixed = base.withOverrides(over);

    expect(mixed.styleFor(SpanKind.KEY).isEmpty).toBe(true);
    expect(mixed.styleFor(SpanKind.STRING).color).toBe(Color.RED);
    expect(mixed.styleFor(SpanKind.STRING).background).toBe(Color.WHITE);
    expect(mixed.styleFor(SpanKind.TYPE)).toStrictEqual(red);
    expect(base.styleFor(SpanKind.STRING)).toStrictEqual(red);
    expect(mixed.entries.map(([name]) => name))
      .toStrictEqual(['key', 'string', 'type']);
    // @ts-expect-error: `null` for a `Palette`, on purpose
    expect(() => base.withOverrides(null)).toThrow(FlanArgError);
  });

  test('takes `null` for a name as its removal', () => {
    const red  = new Style({ color: Color.RED });
    const base = new Palette([
      ['default', red], ['string', new Style({ bold: true })],
      ['border', Style.EMPTY]
    ]);
    const over = Palette.fromValue(parse('{ string: null, border: null }'));

    expect(over.has('string')).toBe(false);
    expect(over.has('border')).toBe(false);
    expect(over.entries).toStrictEqual([['border', null], ['string', null]]);
    expect(over.styleFor(SpanKind.STRING).isEmpty).toBe(true);

    const mixed = base.withOverrides(over);

    expect(mixed.has('border')).toBe(false);
    expect(mixed.has('string')).toBe(false);
    expect(mixed.styleFor(SpanKind.STRING)).toStrictEqual(red);
    expect(mixed.entries.map(([name]) => name)).toStrictEqual(['default']);
    expect(base.has('border')).toBe(true);

    const none = base.withOverrides(new Palette([['default', null]]));

    expect(none.styleFor(SpanKind.KEY).isEmpty).toBe(true);
    expect(none.styleFor(SpanKind.STRING).bold).toBe(true);
  });

  test('resolves each property from the own entry, else `default`', () => {
    const red  = new Style({ color: Color.RED, background: Color.WHITE });
    const bold = new Style({ bold: true });
    const pal  = new Palette([
      ['default', red], ['key', bold], ['type', Style.EMPTY],
      ['string', new Style({ color: null, dim: true })]
    ]);
    const key    = pal.styleFor(SpanKind.KEY);
    const string = pal.styleFor(SpanKind.STRING);

    expect(key.bold).toBe(true);
    expect(key.color).toBe(Color.RED);
    expect(key.background).toBe(Color.WHITE);
    expect(string.dim).toBe(true);
    expect(string.color).toBe(Color.RED);
    expect(pal.styleFor(SpanKind.TYPE)).toStrictEqual(red);
    expect(pal.styleFor(SpanKind.PUNCTUATION)).toStrictEqual(red);
    expect(pal.styleFor(SpanKind.WHITESPACE)).toStrictEqual(red);
    expect(pal.styleFor(SpanKind.RIGHT_MARGIN)).toStrictEqual(red);
    expect(new Palette([]).styleFor(SpanKind.STRING).isEmpty).toBe(true);
    expect(new Palette([['default', Style.EMPTY]])
      .styleFor(SpanKind.STRING).isEmpty).toBe(true);
    expect(Palette.DEFAULT_KEY).toBe('default');
  });

  test('an override layers onto the `default` entry like any other', () => {
    const red  = new Style({ color: Color.RED });
    const bold = new Style({ bold: true });
    const base = new Palette([['default', red]]);
    const over = (o) => base.withOverrides(o).styleFor(SpanKind.STRING);

    expect(over(new Palette([]))).toStrictEqual(red);
    expect(over(new Palette([['default', bold]])).bold).toBe(true);
    expect(over(new Palette([['default', bold]])).color).toBe(Color.RED);
    expect(over(new Palette([['default', new Style({ color: null })]]))
      .isEmpty).toBe(true);
    expect(new Palette([]).withOverrides(base).styleFor(SpanKind.STRING))
      .toStrictEqual(red);
  });

  test('reads the `default` key of a palette record', () => {
    const pal = Palette.fromValue(parse('{ default: { dim: true }, key: {} }'));

    expect(pal.styleFor(SpanKind.KEY).dim).toBe(true);
    expect(pal.styleFor(SpanKind.STRING).dim).toBe(true);
    expect(pal.entries.map(([name]) => name)).toStrictEqual(['default', 'key']);
    expect(Palette.fromValue(parse('{ default: {} }')).entries)
      .toStrictEqual([['default', Style.EMPTY]]);
    expect(() => Palette.fromValue(parse('{ default: 1 }')))
      .toThrow(FlanArgError);
  });

  test('reads a palette record, `null` unsetting a property', () => {
    const palette = Palette.fromValue(parse(`{
      key:    { bold: true },
      string: { color: "red" },
      symbol: { bold: true, dim: true, color: "xterm200" },
      float:  {},
      type:   { color: null, bold: null, background: null }
    }`));

    expect(palette.styleFor(SpanKind.KEY).bold).toBe(true);
    expect(palette.styleFor(SpanKind.KEY).color).toBeNull();
    expect(palette.styleFor(SpanKind.STRING).color).toStrictEqual(Color.RED);
    expect(palette.styleFor(SpanKind.SYMBOL).dim).toBe(true);
    expect(palette.styleFor(SpanKind.SYMBOL).color?.index).toBe(200);
    expect(palette.styleFor(SpanKind.FLOAT).isEmpty).toBe(true);
    expect(palette.styleFor(SpanKind.INT).isEmpty).toBe(true);
    expect(palette.entries.map(([name]) => name))
      .toStrictEqual(['float', 'key', 'string', 'symbol', 'type']);

    const type = palette.entries.find(([n]) => n === 'type')?.[1];

    expect(type?.unsets('color')).toBe(true);
    expect(type?.unsets('bold')).toBe(true);
    expect(type?.unsets('background')).toBe(true);
    expect(type?.unsets('dim')).toBe(false);
  });

  test('throws an argument error for a malformed palette record, by message', () => {
    const bad = (text, message) => {
      expect(() => Palette.fromValue(parse(text))).toThrow(message);
    };

    bad('[1]', '`palette` must be a `Record`.');
    bad('{ florp: {} }', 'Unknown span kind: `florp`.');
    bad('{ zog: {}, key: 1, florp: 5 }', 'Unknown span kinds: `florp` and `zog`.');
    bad('{ key: { background: 1.5 } }', 'Invalid color: must be one color, as a string; got a value of class `Float`.');
    bad('{ key: { color: { ansi16: "red" } } }', 'Invalid color: must be one color, as a string; got a value of class `Record`.');
    bad('{ key: 1 }', '`style` must be a `Record` or a `Null`.');
    bad('{ key: { bold: 1 } }', '`bold` must be a `Boolean` or a `Null`.');
    bad('{ key: { dim: "yes" } }', '`dim` must be a `Boolean` or a `Null`.');
    bad('{ key: { florp: 1 } }', '`style` has unrecognized option `florp`.');
    bad('{ key: { zog: 1, bold: 1, florp: 1 } }', '`style` has unrecognized options `florp` and `zog`.');
    bad('{ string: { florp: 1 }, key: { bold: 1 } }', '`bold` must be a `Boolean` or a `Null`.');
    bad('{ key: { color: "florp" } }', 'Invalid color: `"florp"` is not a standard color name, an `xterm<N>` index, or an RGB value (`#` and three or six hex digits).');
  });

  test('converts to a palette record which makes the same palette', () => {
    const texts = [
      '{}',
      '{ default: {} }',
      '{ default: { background: "white" }, key: { bold: true, color: "red" } }',
      '{ string: { color: "#5454b4", background: "xterm28", dim: null }, '
        + 'border: {}, int: null }'
    ];

    for (const text of texts) {
      const palette = Palette.fromValue(parse(text));
      const value   = palette.toValue();
      const back    = Palette.fromValue(value);

      expect(value.typeName).toBe('record');
      expect(back.toValue().equals(value)).toBe(true);
      expect(back.entries.map(([name]) => name).sort())
        .toStrictEqual(palette.entries.map(([name]) => name).sort());

      for (const kind of SpanKind.ALL) {
        expect(back.has(kind.name)).toBe(palette.has(kind.name));
        expect(back.styleFor(kind).toValue()
          .equals(palette.styleFor(kind).toValue())).toBe(true);
      }
    }

    const removed = Palette.fromValue(parse('{ int: null }')).toValue();

    expect(member(removed, 'int').typeName).toBe('null');
  });
});
