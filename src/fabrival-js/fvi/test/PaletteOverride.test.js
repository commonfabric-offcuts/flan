import { Color, FabrivalArgumentError, Fval1Parser, Palette, SpanKind }
  from '@this/fabrival';
import { PaletteOverride } from '@this/fvi';

const parse  = (text) => Fval1Parser.parseOne(text);
const read   = (text) => PaletteOverride.fromValue(parse(text));
const colorOf = (palette, kind) => palette?.styleFor(kind).color?.name ?? null;

describe('PaletteOverride', () => {
  test('reads a palette record as the override for both modes', () => {
    const override = read('{ string: { color: "red" } }');

    expect(override.light).toBe(override.dark);
    expect(colorOf(override.forMode('light'), SpanKind.STRING)).toBe('red');
    expect(colorOf(override.forMode('dark'), SpanKind.STRING)).toBe('red');
  });

  test('reads a per-mode record, with a missing mode left unchanged', () => {
    const both = read('{ light: { string: { color: "red" } }, dark: { string: { color: "blue" } } }');

    expect(colorOf(both.light, SpanKind.STRING)).toBe('red');
    expect(colorOf(both.dark, SpanKind.STRING)).toBe('blue');

    const darkOnly = read('{ dark: { string: { color: "blue" } } }');

    expect(darkOnly.light).toBeNull();
    expect(darkOnly.forMode('light')).toBeNull();
    expect(colorOf(darkOnly.forMode('dark'), SpanKind.STRING)).toBe('blue');
  });

  test('reads the empty record as an empty override', () => {
    const override = read('{}');

    expect(override.light).toBeInstanceOf(Palette);
    expect(override.light?.entries).toStrictEqual([]);
  });

  test('throws an argument error for a mode key mixed with other keys, by message', () => {
    expect(() => read('{ light: {}, string: { color: "red" } }'))
      .toThrow('A per-mode palette record may only have the keys `light` and `dark`; got `string`.');
    expect(() => read('{ string: { color: "red" }, dark: {} }'))
      .toThrow(FabrivalArgumentError);
  });

  test('names the mode in an error within its palette', () => {
    expect(() => read('{ dark: { string: 1 } }'))
      .toThrow(/^In `dark`: /);
    expect(() => read('{ light: 1 }')).toThrow(FabrivalArgumentError);
    expect(() => read('[1]')).toThrow('`palette` must be of type `record`.');
  });

  test('checks its arguments', () => {
    expect(() => new PaletteOverride('x', null))
      .toThrow(FabrivalArgumentError);
    expect(() => read('{}').forMode('auto')).toThrow(FabrivalArgumentError);
    expect(() => PaletteOverride.fromValue(null))
      .toThrow(FabrivalArgumentError);
    expect(new PaletteOverride(null, null).forMode('dark')).toBeNull();
    expect(Color.RED.name).toBe('red');
  });
});
