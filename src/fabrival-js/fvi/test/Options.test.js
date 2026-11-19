import { FabrivalArgumentError } from '@this/fabrival';

import { AtomicWrites } from '#p/AtomicWrites';
import { Options } from '#p/Options';
import { ReadFormat } from '#p/ReadFormat';
import { TtyOptions } from '#p/TtyOptions';
import { WriteFormat } from '#p/WriteFormat';

describe('Options', () => {
  test('holds the terminal options, and checks them', () => {
    const base = {
      readFormat:  ReadFormat.DEFAULT,
      writeFormat: WriteFormat.DEFAULT,
      readFrom:    [],
      values:      null,
      expression:  'it'
    };
    const tty = new TtyOptions({ color: 'rgb', width: 60 });

    expect(new Options({ ...base, tty }).tty).toBe(tty);
    expect(new Options(base).tty).toBe(TtyOptions.DEFAULT);
    expect(() => new Options({ ...base, tty: {} }))
      .toThrow(FabrivalArgumentError);
    expect(() => new Options({ ...base, tty: null }))
      .toThrow(FabrivalArgumentError);
  });

  test('holds the arguments and their format, and checks them', () => {
    const base = {
      readFormat:  ReadFormat.DEFAULT,
      writeFormat: WriteFormat.DEFAULT,
      readFrom:    [],
      values:      null,
      expression:  'it'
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
      expression:  'it'
    });

    expect(options.readFormat).toBe(ReadFormat.DEFAULT);
    expect(options.noRead).toBe(false);
    expect(options.readFrom).toStrictEqual(['a.txt']);
    expect(options.values).toBeNull();
    expect(options.tty).toBe(TtyOptions.DEFAULT);
    expect(Object.isFrozen(options)).toBe(true);
    expect(Object.isFrozen(options.readFrom)).toBe(true);
  });

  test('holds the program text, and the file it was loaded from', () => {
    const parts = {
      readFormat:  ReadFormat.DEFAULT,
      writeFormat: WriteFormat.DEFAULT,
      readFrom:    [],
      values:      null,
      expression:  'it.type'
    };
    const inline = new Options(parts);
    const loaded = new Options({ ...parts, loadFrom: 'prog.flan' });

    expect(inline.expression).toBe('it.type');
    expect(inline.loadFrom).toBeNull();
    expect(loaded.expression).toBe('it.type');
    expect(loaded.loadFrom).toBe('prog.flan');
  });

  test('holds `noRead`, and checks it', () => {
    const parts = {
      readFormat:  ReadFormat.DEFAULT,
      writeFormat: WriteFormat.DEFAULT,
      readFrom:    [],
      values:      null,
      expression:  'it'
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
      expression:  'it'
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
      readFrom: [], values: ['1'], expression: 'it'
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
    expect(() => new Options({ ...good, writeFormat: 'compact' }))
      .toThrow(FabrivalArgumentError);
  });
});
