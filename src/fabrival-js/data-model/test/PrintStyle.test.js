import { Fval1Parser } from '@this/codec-fval1';
import { PrintStyle } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

describe('PrintStyle', () => {
  const palette = Fval1Parser.parseOne('{ string: { color: "red" } }');

  test('holds a depth and a palette', () => {
    const style = new PrintStyle('rgb', palette);

    expect(style.depth).toBe('rgb');
    expect(style.palette).toBe(palette);
    expect(Object.isFrozen(style)).toBe(true);
  });

  test('leaves what the values mean to whatever renders by it', () => {
    const odd   = Fval1Parser.parseOne('{ florp: 1 }');
    const style = new PrintStyle('florp', odd);

    expect(style.depth).toBe('florp');
    expect(style.palette).toBe(odd);
  });

  test('names its option keys', () => {
    expect([PrintStyle.KEY_COLOR, PrintStyle.KEY_PALETTE])
      .toStrictEqual(['color', 'palette']);
    expect(PrintStyle.NO_COLOR_NAME).toBe('none');
  });

  test('checks its arguments', () => {
    const array = Fval1Parser.parseOne('[1]');

    expect(() => new PrintStyle(1, palette)).toThrow(FabrivalArgumentError);
    expect(() => new PrintStyle('rgb', array)).toThrow(FabrivalArgumentError);
    expect(() => new PrintStyle('rgb', null)).toThrow(FabrivalArgumentError);
    expect(() => new PrintStyle('rgb', {})).toThrow(FabrivalArgumentError);
  });
});
