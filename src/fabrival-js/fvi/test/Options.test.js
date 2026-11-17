import { FabrivalArgumentError, Palette } from '@this/fabrival';
import { PaletteOverride } from '@this/fvi';

import { AtomicWrites } from '#p/AtomicWrites';
import { ColorChoice } from '#p/ColorChoice';
import { Options } from '#p/Options';
import { ReadFormat } from '#p/ReadFormat';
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
    expect(new Options({ ...base, width: 50 }).width).toBe(50);
    expect(new Options({ ...base, width: 1000000 }).width).toBe(1000000);
    expect(new Options({ ...base, width: Options.UNLIMITED_WIDTH }).width)
      .toBe(Infinity);

    for (const width of [0, 49, 1000001, 2 ** 60, 50.5, NaN, -Infinity, '50']) {
      expect(() => new Options({ ...base, width }))
        .toThrow(FabrivalArgumentError);
    }
  });

  test('bounds the output width at 50 through 1000000', () => {
    expect(Options.MIN_WIDTH).toBe(50);
    expect(Options.MAX_WIDTH).toBe(1000000);

    for (const [width, inRange] of [
      [49, false], [50, true], [1000000, true], [1000001, false], [50.5, false],
      ['50', false], [null, false], [Options.UNLIMITED_WIDTH, false]
    ]) {
      expect(Options.isWidthInRange(width)).toBe(inRange);
    }
  });

  test('clamps a column count to the output width range', () => {
    for (const [columns, width] of [
      [1, 50], [49, 50], [50, 50], [51, 51], [999999, 999999],
      [1000000, 1000000], [1000001, 1000000], [2 ** 60, 1000000]
    ]) {
      expect(Options.clampWidth(columns)).toBe(width);
    }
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

  test('holds `atomicWrites`, `auto` by default, and checks it', () => {
    const parts = {
      readFormat:  ReadFormat.DEFAULT,
      writeFormat: WriteFormat.DEFAULT,
      readFrom:    [],
      values:      null,
      expression:  'value'
    };
    const off   = AtomicWrites.parse('off');

    expect(new Options(parts).atomicWrites).toBe(AtomicWrites.DEFAULT);
    expect(new Options({ ...parts, atomicWrites: off }).atomicWrites).toBe(off);
    expect(() => new Options({ ...parts, atomicWrites: 'off' }))
      .toThrow(FabrivalArgumentError);
  });

  test('throws an argument error for a bad part', () => {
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
