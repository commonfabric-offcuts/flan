import { Fval1Parser } from '@this/codec-fval1';
import { FlanArgError } from '@this/error';
import { DefaultPalette } from '@this/std-tty';

// Resolving the default palettes for a depth is `core:tty`'s
// `resolvePalette()`, written in Flan: see `@this/flan-system`'s tests.

const MODES = ['light', 'dark'];

const textOf = (mode) =>
  (mode === 'light') ? DefaultPalette.LIGHT_TEXT : DefaultPalette.DARK_TEXT;

/**
 * Gets the names a palette record styles: its keys whose style is not
 * `null`.
 *
 * @param {*} record The palette record.
 * @returns {Array<string>} The names, sorted.
 */
const styledOf = (record) => [...record.entries()]
  .filter(([name_unused, style]) => style.typeName !== 'null')
  .map(([name]) => name)
  .sort();

describe('DefaultPalette', () => {
  test.each(MODES)('the %s palette is a record text, as a record', (mode) => {
    const value = Fval1Parser.parseOne(textOf(mode));

    expect(value.typeName).toBe('record');
    expect(DefaultPalette.recordForMode(mode).equals(value)).toBe(true);
    expect(DefaultPalette.recordForMode(mode)).toBe((mode === 'light')
      ? DefaultPalette.LIGHT
      : DefaultPalette.DARK);
  });

  test.each(MODES)('the %s palette styles every kind but the ones left to `default`', (mode) => {
    const toDefault = [
      'punctuation', 'delimiter', 'whitespace', 'indent', 'rightMargin', 'border'
    ];
    const styled    = styledOf(DefaultPalette.recordForMode(mode))
      .filter((name) => name !== 'default');

    for (const name of toDefault) {
      expect(styled).not.toContain(name);
    }

    expect(styled.length).toBeGreaterThan(5);
  });

  test('the two palettes style the same kinds', () => {
    expect(styledOf(DefaultPalette.DARK))
      .toStrictEqual(styledOf(DefaultPalette.LIGHT));
  });

  test('throws an argument error for an unknown mode', () => {
    expect(() => DefaultPalette.recordForMode('auto')).toThrow(FlanArgError);
    expect(() => DefaultPalette.recordForMode('')).toThrow(FlanArgError);
  });
});
