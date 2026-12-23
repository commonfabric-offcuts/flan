import { TtyOptions, WriteFormat } from '@this/cli-common';
import { Fval1Parser } from '@this/codec-fval1';
import { FabricBoolean } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { IncrementalWrites } from '#p/IncrementalWrites';
import { Options } from '#p/Options';
import { ReadFormat } from '#p/ReadFormat';

/**
 * Makes tty options from the text of their record.
 *
 * @param {string} text The text.
 * @returns {TtyOptions} The options.
 */
const ttyOf = (text) => TtyOptions.fromValue(Fval1Parser.parseOne(text));

describe('Options', () => {
  test('holds the tty options, and checks them', () => {
    const base = {
      readFormat:  ReadFormat.DEFAULT,
      writeFormat: WriteFormat.DEFAULT,
      readFrom:    [],
      values:      null,
      expression:  'it'
    };
    const tty = ttyOf('{ color: @rgb, width: 60 }');

    expect(new Options({ ...base, tty }).tty).toBe(tty);
    expect(new Options(base).tty).toBe(TtyOptions.DEFAULT);
    expect(() => new Options({ ...base, tty: {} }))
      .toThrow(FlanArgError);
    expect(() => new Options({ ...base, tty: null }))
      .toThrow(FlanArgError);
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
      .toThrow(FlanArgError);
    expect(() => new Options({ ...base, args: [1] }))
      .toThrow(FlanArgError);
    expect(() => new Options({ ...base, argFormat: 'fval1:compact' }))
      .toThrow(FlanArgError);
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
      expression:  'it.class'
    };
    const inline = new Options(parts);
    const loaded = new Options({ ...parts, loadFrom: 'prog.flan' });

    expect(inline.expression).toBe('it.class');
    expect(inline.loadFrom).toBeNull();
    expect(loaded.expression).toBe('it.class');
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
      .toThrow(FlanArgError);
  });

  test('holds `incrementalWrites`, `auto` by default, and checks it', () => {
    const parts = {
      readFormat:  ReadFormat.DEFAULT,
      writeFormat: WriteFormat.DEFAULT,
      readFrom:    [],
      values:      null,
      expression:  'it'
    };
    const off   = IncrementalWrites.parse('off');

    expect(new Options(parts).incrementalWrites)
      .toBe(IncrementalWrites.DEFAULT);
    expect(new Options({ ...parts, incrementalWrites: off }).incrementalWrites)
      .toBe(off);
    expect(() => new Options({ ...parts, incrementalWrites: 'off' }))
      .toThrow(FlanArgError);
  });

  test('throws an argument error for a bad part', () => {
    const good = {
      readFormat: ReadFormat.parse('fvj1'), writeFormat: WriteFormat.parse('fvj1'),
      readFrom: [], values: ['1'], expression: 'it'
    };

    expect(() => new Options({ ...good, readFormat: 'fvj1' }))
      .toThrow(FlanArgError);
    expect(() => new Options({ ...good, expression: null }))
      .toThrow(FlanArgError);
    expect(() => new Options({ ...good, loadFrom: 1 }))
      .toThrow(FlanArgError);
    expect(() => new Options({ ...good, readFrom: 'a' }))
      .toThrow(FlanArgError);
    expect(() => new Options({ ...good, values: [1] }))
      .toThrow(FlanArgError);
    expect(() => new Options({ ...good, writeFormat: 'compact' }))
      .toThrow(FlanArgError);
  });

  describe('printOptions()', () => {
    const base  = {
      readFormat:  ReadFormat.DEFAULT,
      writeFormat: WriteFormat.DEFAULT,
      readFrom:    [],
      values:      null,
      expression:  'it'
    };
    const facts = (isTTY) => ({
      isTTY, columns: isTTY ? 80 : null, env: {}, queryBackground: () => null
    });
    const incrementalOf = (parts, isTTY) => new Options({ ...base, ...parts })
      .printOptions(facts(isTTY)).getElseNull('incrementalWrites')
      ?.equals(FabricBoolean.TRUE);

    test('is what the tty options resolve to, with `incrementalWrites`', () => {
      const tty     = ttyOf('{ color: @rgb, width: 60 }');
      const options = new Options({ ...base, tty });
      const record  = options.printOptions(facts(false));
      const ttyPart = tty.printOptions(WriteFormat.DEFAULT, facts(false));

      for (const [key, value] of ttyPart.entries()) {
        expect(record.getElseNull(key)?.equals(value)).toBe(true);
      }

      expect([...record.entries()])
        .toHaveLength([...ttyPart.entries()].length + 1);
      expect(record.getElseNull('incrementalWrites')
        ?.equals(FabricBoolean.FALSE)).toBe(true);
    });

    test.each`
      mode      | tty                  | isTTY    | incremental
      ${'on'}   | ${TtyOptions.DEFAULT} | ${false} | ${true}
      ${'on'}   | ${TtyOptions.NONE}    | ${true}  | ${true}
      ${'off'}  | ${TtyOptions.DEFAULT} | ${true}  | ${false}
      ${'auto'} | ${TtyOptions.DEFAULT} | ${true}  | ${true}
      ${'auto'} | ${TtyOptions.DEFAULT} | ${false} | ${false}
      ${'auto'} | ${TtyOptions.NONE}    | ${true}  | ${false}
      ${'auto'} | ${TtyOptions.NONE}    | ${false} | ${false}
    `('resolves `--incremental-writes=$mode` with a terminal $isTTY to $incremental', ({ mode, tty, isTTY, incremental }) => {
      const incrementalWrites = IncrementalWrites.parse(mode);

      expect(incrementalOf({ incrementalWrites, tty }, isTTY))
        .toBe(incremental);
    });

    test('goes by the terminal with a record which detects nothing', () => {
      const tty = ttyOf('{ color: @none, width: @none }');

      expect(incrementalOf({ tty }, true)).toBe(true);
      expect(incrementalOf({ tty }, false)).toBe(false);
    });
  });
});
