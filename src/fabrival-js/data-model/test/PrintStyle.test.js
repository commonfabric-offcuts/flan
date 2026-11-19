import { Fval1Parser } from '@this/codec-fval1';
import { PrintStyle } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

describe('PrintStyle', () => {
  const palette = Fval1Parser.parseOne('{ string: { color: "red" } }');

  test('holds a palette', () => {
    const style = new PrintStyle(palette);

    expect(style.palette).toBe(palette);
    expect(Object.isFrozen(style)).toBe(true);
  });

  test('leaves what the palette means to whatever renders by it', () => {
    const odd = Fval1Parser.parseOne('{ florp: 1 }');

    expect(new PrintStyle(odd).palette).toBe(odd);
  });

  test('names its option key', () => {
    expect(PrintStyle.KEY_PALETTE).toBe('palette');
  });

  test('checks its arguments', () => {
    const array = Fval1Parser.parseOne('[1]');

    expect(() => new PrintStyle(array)).toThrow(FabrivalArgumentError);
    expect(() => new PrintStyle(null)).toThrow(FabrivalArgumentError);
    expect(() => new PrintStyle({})).toThrow(FabrivalArgumentError);
    expect(() => new PrintStyle('rgb')).toThrow(FabrivalArgumentError);
  });
});
