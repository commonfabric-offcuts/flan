import { FabrivalArgumentError, Palette } from '@this/fabrival';
import { PaletteOverride } from '@this/fvi';

import { ColorChoice } from '#p/ColorChoice';
import { Options } from '#p/Options';
import { Source } from '#p/Source';
import { WriteFormat } from '#p/WriteFormat';

describe('Options', () => {
  test('holds the color parts, and checks them', () => {
    const base = {
      readFormat:  'fval1',
      writeFormat: WriteFormat.DEFAULT,
      read:        'value-stream',
      readFrom:    [],
      values:      null,
      expression:  'value'
    };
    const choice  = new ColorChoice('on', 'rgb');
    const palette = new PaletteOverride(new Palette([]), null);
    const options =
      new Options({ ...base, color: choice, colorPalette: palette });

    expect(options.color).toBe(choice);
    expect(options.colorPalette).toBe(palette);
    expect(new Options({ ...base, colorMode: 'dark' }).colorMode).toBe('dark');
    expect(() => new Options({ ...base, colorMode: 'darkish' }))
      .toThrow(FabrivalArgumentError);
    expect(() => new Options({ ...base, color: 'on' }))
      .toThrow(FabrivalArgumentError);
    expect(() => new Options({ ...base, colorPalette: {} }))
      .toThrow(FabrivalArgumentError);
    expect(new Options(base).width).toBeNull();
    expect(new Options({ ...base, width: 40 }).width).toBe(40);
    expect(() => new Options({ ...base, width: 0 }))
      .toThrow(FabrivalArgumentError);
    expect(() => new Options({ ...base, width: '40' }))
      .toThrow(FabrivalArgumentError);
  });

  test('holds its parts, frozen', () => {
    const options = new Options({
      readFormat:  'fval1',
      writeFormat: WriteFormat.DEFAULT,
      read:        'value-stream',
      readFrom:    ['a.txt'],
      values:      null,
      expression:  'value'
    });

    expect(options.readFormat).toBe('fval1');
    expect(options.readFrom).toStrictEqual(['a.txt']);
    expect(options.values).toBeNull();
    expect(options.defaultHash).toBe('fid1');
    expect(options.color).toBe(ColorChoice.DEFAULT);
    expect(options.colorPalette).toBeNull();
    expect(options.colorMode).toBe('auto');
    expect(new Options({
      readFormat:  'fval1',
      writeFormat: WriteFormat.DEFAULT,
      read:        'value-stream',
      readFrom:    [],
      values:      null,
      expression:  'value',
      defaultHash: 'fid1'
    }).defaultHash).toBe('fid1');
    expect(Object.isFrozen(options)).toBe(true);
    expect(Object.isFrozen(options.readFrom)).toBe(true);
  });

  test('accepts each read mode, and only those', () => {
    const parts = {
      readFormat:  'fval1',
      writeFormat: WriteFormat.DEFAULT,
      readFrom:    [],
      values:      null,
      expression:  'value'
    };

    expect(Options.READ_MODES)
      .toStrictEqual(
        ['value-stream', 'one-value', 'one-literal-string', 'nothing']);
    for (const read of Options.READ_MODES) {
      expect(new Options({ ...parts, read }).read).toBe(read);
    }
    expect(() => new Options({ ...parts, read: 'two-values' }))
      .toThrow(FabrivalArgumentError);
  });

  test('rejects a bad part', () => {
    const good = {
      readFormat: 'fvj1', writeFormat: WriteFormat.parse('fvj1'),
      read: 'one-value',
      readFrom: [], values: ['1'], expression: 'value'
    };

    expect(() => new Options({ ...good, read: null }))
      .toThrow(FabrivalArgumentError);
    expect(() => new Options({ ...good, readFrom: 'a' }))
      .toThrow(FabrivalArgumentError);
    expect(() => new Options({ ...good, values: [1] }))
      .toThrow(FabrivalArgumentError);
    expect(() => new Options({ ...good, defaultHash: 1 }))
      .toThrow(FabrivalArgumentError);
    expect(() => new Options({ ...good, writeFormat: 'compact' }))
      .toThrow(FabrivalArgumentError);
  });
});

describe('Source', () => {
  test('is either text or a path, never both', () => {
    const text = Source.forValue(2, '[1]');
    const file = Source.forPath('-', false);

    expect(text.name).toBe('--value #2');
    expect(text.hasText).toBe(true);
    expect(text.text).toBe('[1]');
    expect(text.oneValue).toBe(true);
    expect(() => text.path).toThrow(FabrivalArgumentError);

    expect(file.name).toBe('stdin');
    expect(file.hasText).toBe(false);
    expect(file.path).toBe('-');
    expect(() => file.text).toThrow(FabrivalArgumentError);
    expect(Object.isFrozen(file)).toBe(true);
  });

  test('rejects bad parts', () => {
    expect(() => new Source('x', 'a', 'b', true))
      .toThrow(FabrivalArgumentError);
    expect(() => new Source('x', null, null, true))
      .toThrow(FabrivalArgumentError);
    expect(() => new Source('x', 'a', null, 'yes'))
      .toThrow(FabrivalArgumentError);
  });
});
