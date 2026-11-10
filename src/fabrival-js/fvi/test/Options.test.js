import { FabrivalArgumentError, Palette } from '@this/fabrival';
import { PaletteOverride } from '@this/fvi';

import { ColorChoice } from '#p/ColorChoice';
import { Options } from '#p/Options';
import { ReadFormat } from '#p/ReadFormat';
import { Source } from '#p/Source';
import { WriteFormat } from '#p/WriteFormat';

describe('Options', () => {
  test('holds the color parts, and checks them', () => {
    const base = {
      readFormat:  ReadFormat.DEFAULT,
      writeFormat: WriteFormat.DEFAULT,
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

  test('holds the arguments and their format, and checks them', () => {
    const base = {
      readFormat:  ReadFormat.DEFAULT,
      writeFormat: WriteFormat.DEFAULT,
      readFrom:    [],
      values:      null,
      expression:  'value'
    };

    expect(new Options(base).args).toStrictEqual([]);
    expect(new Options(base).argFormat).toBe('string');
    expect(new Options({ ...base, args: ['a', '--b'] }).args)
      .toStrictEqual(['a', '--b']);
    expect(Object.isFrozen(new Options({ ...base, args: ['a'] }).args)).toBe(true);
    expect(new Options({ ...base, argFormat: 'json' }).argFormat).toBe('json');
    expect(() => new Options({ ...base, args: 'a' }))
      .toThrow(FabrivalArgumentError);
    expect(() => new Options({ ...base, args: [1] }))
      .toThrow(FabrivalArgumentError);
    expect(() => new Options({ ...base, argFormat: 'fval1:compact' }))
      .toThrow(FabrivalArgumentError);
  });

  test('holds its parts, frozen', () => {
    const options = new Options({
      readFormat:  ReadFormat.DEFAULT,
      writeFormat: WriteFormat.DEFAULT,
      readFrom:    ['a.txt'],
      values:      null,
      expression:  'value'
    });

    expect(options.readFormat).toBe(ReadFormat.DEFAULT);
    expect(options.noRead).toBe(false);
    expect(options.readFrom).toStrictEqual(['a.txt']);
    expect(options.values).toBeNull();
    expect(options.defaultHash).toBe('fid1');
    expect(options.color).toBe(ColorChoice.DEFAULT);
    expect(options.colorPalette).toBeNull();
    expect(options.colorMode).toBe('auto');
    expect(new Options({
      readFormat:  ReadFormat.DEFAULT,
      writeFormat: WriteFormat.DEFAULT,
      readFrom:    [],
      values:      null,
      expression:  'value',
      defaultHash: 'fid1'
    }).defaultHash).toBe('fid1');
    expect(Object.isFrozen(options)).toBe(true);
    expect(Object.isFrozen(options.readFrom)).toBe(true);
  });

  test('holds the program text, and the file it was loaded from', () => {
    const parts = {
      readFormat:  ReadFormat.DEFAULT,
      writeFormat: WriteFormat.DEFAULT,
      readFrom:    [],
      values:      null,
      expression:  'value.type'
    };
    const inline = new Options(parts);
    const loaded = new Options({ ...parts, loadFrom: 'prog.flan' });

    expect(inline.expression).toBe('value.type');
    expect(inline.loadFrom).toBeNull();
    expect(loaded.expression).toBe('value.type');
    expect(loaded.loadFrom).toBe('prog.flan');
  });

  test('holds `noRead`, and checks it', () => {
    const parts = {
      readFormat:  ReadFormat.DEFAULT,
      writeFormat: WriteFormat.DEFAULT,
      readFrom:    [],
      values:      null,
      expression:  'value'
    };

    expect(new Options({ ...parts, noRead: true }).noRead).toBe(true);
    expect(new Options({ ...parts, noRead: false }).noRead).toBe(false);
    expect(() => new Options({ ...parts, noRead: 'yes' }))
      .toThrow(FabrivalArgumentError);
  });

  test('rejects a bad part', () => {
    const good = {
      readFormat: ReadFormat.parse('fvj1'), writeFormat: WriteFormat.parse('fvj1'),
      readFrom: [], values: ['1'], expression: 'value'
    };

    expect(() => new Options({ ...good, readFormat: 'fvj1' }))
      .toThrow(FabrivalArgumentError);
    expect(() => new Options({ ...good, expression: null }))
      .toThrow(FabrivalArgumentError);
    expect(() => new Options({ ...good, loadFrom: 1 }))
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

    expect(text.name).toBe('--read-value #2');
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
