import { Fval1Parser } from '@this/codec-fval1';
import { PrintStyle } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

describe('PrintStyle', () => {
  test('holds a depth, a mode, a palette, and a width', () => {
    const palette = Fval1Parser.parseOne('{ string: { color: "red" } }');
    const style   = new PrintStyle('rgb', 'dark', palette, 80);

    expect(style.depth).toBe('rgb');
    expect(style.mode).toBe('dark');
    expect(style.palette).toBe(palette);
    expect(style.width).toBe(80);
    expect(Object.isFrozen(style)).toBe(true);
  });

  test('defaults to the light mode, no palette, and no width limit', () => {
    const style = new PrintStyle('ansi16');

    expect(style.mode).toBe('light');
    expect(style.palette).toBeNull();
    expect(style.width).toBe(Infinity);
    expect(PrintStyle.DEFAULT_MODE).toBe('light');
    expect(PrintStyle.UNLIMITED_WIDTH).toBe(Infinity);
    expect(PrintStyle.NO_WIDTH_NAME).toBe('none');
  });

  test('leaves what the names mean to whatever renders by it', () => {
    const style = new PrintStyle('florp', 'like', null, 3);

    expect(style.depth).toBe('florp');
    expect(style.mode).toBe('like');
    expect(style.width).toBe(3);
  });

  test('names its option keys', () => {
    expect([
      PrintStyle.KEY_COLOR, PrintStyle.KEY_COLOR_MODE,
      PrintStyle.KEY_COLOR_PALETTE, PrintStyle.KEY_WIDTH
    ]).toStrictEqual(['color', 'colorMode', 'colorPalette', 'width']);
  });

  test('checks its arguments', () => {
    const array = Fval1Parser.parseOne('[1]');

    expect(() => new PrintStyle(1)).toThrow(FabrivalArgumentError);
    expect(() => new PrintStyle('rgb', 1)).toThrow(FabrivalArgumentError);
    expect(() => new PrintStyle('rgb', 'dark', array))
      .toThrow(FabrivalArgumentError);
    expect(() => new PrintStyle('rgb', 'dark', {}))
      .toThrow(FabrivalArgumentError);
    expect(() => new PrintStyle('rgb', 'dark', null, 80.5))
      .toThrow(FabrivalArgumentError);
    expect(() => new PrintStyle('rgb', 'dark', null, -Infinity))
      .toThrow(FabrivalArgumentError);
    expect(() => new PrintStyle('rgb', 'dark', null, '80'))
      .toThrow(FabrivalArgumentError);
  });
});
