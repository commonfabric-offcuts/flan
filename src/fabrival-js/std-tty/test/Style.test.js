import { FabrivalArgumentError } from '@this/error';
import { Color, Style } from '@this/std-tty';

/**
 * Gets a member of a record value which has it.
 *
 * @param {*} record The record.
 * @param {string} key The key.
 * @returns {*} The member.
 */
const member = (record, key) => record.getElseNull(key);

describe('Style', () => {
  test('holds its parts, frozen, reading absent ones as unset', () => {
    const style = new Style({ color: Color.RED });

    expect(style.bold).toBe(false);
    expect(style.dim).toBe(false);
    expect(style.color).toBe(Color.RED);
    expect(style.background).toBeNull();
    expect(style.gives('color')).toBe(true);
    expect(style.gives('bold')).toBe(false);
    expect(style.isEmpty).toBe(false);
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

  test('may be empty, and tells unset from absent', () => {
    expect(new Style().isEmpty).toBe(true);
    expect(new Style({}).isEmpty).toBe(true);
    expect(Style.EMPTY.isEmpty).toBe(true);

    const unset = new Style({ color: null, bold: null });

    expect(unset.isEmpty).toBe(true);
    expect(unset.color).toBeNull();
    expect(unset.bold).toBe(false);
    expect(unset.unsets('color')).toBe(true);
    expect(unset.unsets('bold')).toBe(true);
    expect(unset.unsets('dim')).toBe(false);
    expect(Style.EMPTY.unsets('color')).toBe(false);
    expect(Style.PROPERTIES)
      .toStrictEqual(['bold', 'dim', 'color', 'background']);
  });

  test('fills in from defaults, property by property', () => {
    const own      = new Style({ color: Color.GREEN, dim: null });
    const defaults = new Style({ color: Color.RED, background: Color.WHITE,
      dim: true });
    const filled   = own.withDefaults(defaults);

    expect(filled.color).toBe(Color.GREEN);
    expect(filled.background).toBe(Color.WHITE);
    expect(filled.dim).toBe(true);
    expect(filled.bold).toBe(false);
    expect(filled.gives('bold')).toBe(false);
    expect(filled.unsets('dim')).toBe(false);
    expect(Style.EMPTY.withDefaults(Style.EMPTY).isEmpty).toBe(true);
    // @ts-expect-error: `null` for a `Style`, on purpose
    expect(() => own.withDefaults(null)).toThrow(FabrivalArgumentError);
  });

  test('layers another style over itself, an unset removing a value', () => {
    const base = new Style({ color: Color.GREEN, bold: true });
    const over = new Style({ color: null, background: Color.WHITE });
    const mix  = base.layer(over);

    expect(mix.color).toBeNull();
    expect(mix.gives('color')).toBe(false);
    expect(mix.unsets('color')).toBe(false);
    expect(mix.bold).toBe(true);
    expect(mix.background).toBe(Color.WHITE);
    expect(base.layer(Style.EMPTY)).toStrictEqual(base);
    expect(Style.EMPTY.layer(over).background).toBe(Color.WHITE);
    expect(Style.EMPTY.layer(new Style({ color: null })).isEmpty).toBe(true);
    // @ts-expect-error: `null` for a `Style`, on purpose
    expect(() => base.layer(null)).toThrow(FabrivalArgumentError);
  });

  test('throws an argument error for malformed parts', () => {
    expect(() => new Style(null)).toThrow(FabrivalArgumentError);
    expect(() => new Style({ bold: 1 })).toThrow(FabrivalArgumentError);
    expect(() => new Style({ dim: 'yes' })).toThrow(FabrivalArgumentError);
    expect(() => new Style({ color: 'red' })).toThrow(FabrivalArgumentError);
    expect(() => new Style({ background: 'red' }))
      .toThrow(FabrivalArgumentError);
    expect(() => Style.EMPTY.gives('florp')).toThrow(FabrivalArgumentError);
  });

  test('converts to a style record: what it gives, and `null` for what it unsets', () => {
    const style = new Style(
      { bold: true, dim: null, color: Color.RED, background: undefined });
    const value = style.toValue();

    expect([...value.keys()]).toStrictEqual(['bold', 'color', 'dim']);
    expect(member(value, 'bold').value).toBe(true);
    expect(member(value, 'dim').typeName).toBe('null');
    expect(member(value, 'color').equals(Color.RED.toValue())).toBe(true);
    expect([...Style.EMPTY.toValue().keys()]).toStrictEqual([]);
    expect(member(new Style({ bold: false }).toValue(), 'bold').value)
      .toBe(false);
  });
});
