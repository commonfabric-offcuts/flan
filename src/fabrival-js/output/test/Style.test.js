import { FabrivalArgumentError } from '@this/error';
import { Color, Style } from '@this/output';

describe('Style', () => {
  test('holds its parts, frozen, with defaults', () => {
    const style = new Style({ color: Color.RED });

    expect(style.bold).toBe(false);
    expect(style.dim).toBe(false);
    expect(style.color).toBe(Color.RED);
    expect(Object.isFrozen(style)).toBe(true);

    const both = new Style({ bold: true, dim: true });

    expect(both.bold).toBe(true);
    expect(both.dim).toBe(true);
    expect(both.color).toBeNull();
    expect(both.background).toBeNull();
  });

  test('holds a background, alone or with a foreground', () => {
    const alone = new Style({ background: Color.WHITE });
    const both  = new Style({ color: Color.RED, background: Color.WHITE });

    expect(alone.background).toBe(Color.WHITE);
    expect(alone.color).toBeNull();
    expect(both.color).toBe(Color.RED);
    expect(both.background).toBe(Color.WHITE);
  });

  test('rejects an empty style and malformed parts', () => {
    expect(() => new Style({}))
      .toThrow('A style must have an attribute or a color.');
    expect(() => new Style({ bold: 1 })).toThrow(FabrivalArgumentError);
    expect(() => new Style({ dim: 'yes' })).toThrow(FabrivalArgumentError);
    expect(() => new Style({ color: 'red' })).toThrow(FabrivalArgumentError);
    expect(() => new Style({ background: 'red' }))
      .toThrow(FabrivalArgumentError);
  });
});
