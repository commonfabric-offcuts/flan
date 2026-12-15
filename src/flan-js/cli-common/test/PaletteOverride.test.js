import { Fval1Parser } from '@this/codec-fval1';
import { FlanArgError } from '@this/error';
import { SpanKind } from '@this/output';
import { Palette } from '@this/std-tty';

import { PaletteOverride } from '#x/PaletteOverride';

const parse  = (text) => Fval1Parser.parseOne(text);
const read   = (text) => PaletteOverride.fromValue(parse(text));
const colorOf = (palette, kind) => {
  return palette?.styleFor(kind).color?.toValue().value ?? null;
};

describe('PaletteOverride', () => {
  test('reads a palette record as the override for both modes', () => {
    const override = read('{ string: { color: "red" } }');

    expect(override.recordForMode('light')).toBe(override.recordForMode('dark'));
    expect(colorOf(override.forMode('light', 'ansi16'), SpanKind.STRING))
      .toBe('red');
    expect(colorOf(override.forMode('dark', 'ansi16'), SpanKind.STRING))
      .toBe('red');
  });

  test('reads a per-mode record, with a missing mode left unchanged', () => {
    const both = read('{ light: { string: { color: "red" } }, dark: { string: { color: "blue" } } }');

    expect(colorOf(both.forMode('light', 'ansi16'), SpanKind.STRING))
      .toBe('red');
    expect(colorOf(both.forMode('dark', 'ansi16'), SpanKind.STRING))
      .toBe('blue');

    const darkOnly = read('{ dark: { string: { color: "blue" } } }');

    expect(darkOnly.recordForMode('light')).toBeNull();
    expect(darkOnly.forMode('light', 'rgb')).toBeNull();
    expect(colorOf(darkOnly.forMode('dark', 'ansi16'), SpanKind.STRING))
      .toBe('blue');
  });

  test('resolves each color for the depth asked for', () => {
    const override = read(
      '{ string: { color: { ansi16: "red", rgb: "#ee4444" } }, int: { color: "xterm28" } }');
    const at = (depth, kind) => colorOf(override.forMode('dark', depth), kind);

    expect(at('ansi16', SpanKind.STRING)).toBe('red');
    expect(at('xterm256', SpanKind.STRING)).toBe('xterm203');
    expect(at('rgb', SpanKind.STRING)).toBe('#ee4444');
    expect(at('ansi16', SpanKind.INT)).toBe('green');
    expect(at('xterm256', SpanKind.INT)).toBe('xterm28');
    expect(at('rgb', SpanKind.INT)).toBe('#008700');
  });

  test('says whether a mode\'s override has an entry', () => {
    const override = read('{ dark: { border: {}, string: null } }');

    expect(override.hasForMode('dark', 'border')).toBe(true);
    expect(override.hasForMode('dark', 'string')).toBe(false);
    expect(override.hasForMode('dark', 'key')).toBe(false);
    expect(override.hasForMode('light', 'border')).toBe(false);
  });

  test('reads the empty record as an empty override', () => {
    const override = read('{}');

    expect(override.forMode('light', 'rgb')).toBeInstanceOf(Palette);
    expect(override.forMode('light', 'rgb')?.entries).toStrictEqual([]);
  });

  test('throws an argument error for a mode key mixed with other keys, by message', () => {
    expect(() => read('{ light: {}, string: { color: "red" } }'))
      .toThrow('A per-mode palette record may only have the keys `light` and `dark`; got `string`.');
    expect(() => read('{ string: { color: "red" }, dark: {} }'))
      .toThrow(FlanArgError);
  });

  test('refuses a malformed palette when it is read, by message', () => {
    expect(() => read('{ string: { color: "florp" } }'))
      .toThrow('Invalid color: `"florp"` is not a standard color name');
    expect(() => read('{ string: { color: { rgb: 1 } } }'))
      .toThrow('Invalid color: `rgb` must be an RGB value');
    expect(() => read('{ string: { color: 1 } }'))
      .toThrow('Invalid color: a value of class `Int` is not a color.');
    expect(() => read('{ florp: {} }')).toThrow('Unknown span kind: `florp`.');
  });

  test('names the mode in an error within its palette', () => {
    expect(() => read('{ dark: { string: 1 } }'))
      .toThrow(/^In `dark`: /);
    expect(() => read('{ light: 1 }')).toThrow(FlanArgError);
    expect(() => read('[1]')).toThrow('`palette` must be of type `record`.');
  });

  test('checks its arguments', () => {
    // @ts-expect-error: a string for a value, on purpose
    expect(() => new PaletteOverride('x', null))
      .toThrow(FlanArgError);
    expect(() => new PaletteOverride(parse('{ florp: {} }'), null))
      .toThrow(FlanArgError);
    expect(() => read('{}').forMode('auto', 'rgb'))
      .toThrow(FlanArgError);
    expect(() => read('{}').recordForMode('auto'))
      .toThrow(FlanArgError);
    // @ts-expect-error: `null` for a value, on purpose
    expect(() => PaletteOverride.fromValue(null))
      .toThrow(FlanArgError);
    expect(new PaletteOverride(null, null).forMode('dark', 'rgb')).toBeNull();
  });
});
