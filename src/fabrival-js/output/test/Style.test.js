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
  });

  test('rejects an empty style and malformed parts', () => {
    expect(() => new Style({}))
      .toThrow('A style must have an attribute or a color.');
    expect(() => new Style({ bold: 1 })).toThrow(FabrivalArgumentError);
    expect(() => new Style({ dim: 'yes' })).toThrow(FabrivalArgumentError);
    expect(() => new Style({ color: 'red' })).toThrow(FabrivalArgumentError);
  });
});
