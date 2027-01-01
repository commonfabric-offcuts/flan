import { StandardStreams } from '@this/cli-common';
import {
  FabricArray, FabricInt, FabricRecord, FabricString, JsValueUtil
} from '@this/data-model';
import { FlanInternalError, FlanRuntimeError } from '@this/error';
import { PrintFormat } from '@this/std-print';
import { Utf8 } from '@this/util';
import { hostError } from 'flan-tester/unit/hostError.js';

import { RunOutput } from '#p/RunOutput';

/**
 * Makes an output over an I/O environment which logs what is done through it,
 * in order: `<fd>: <text>` for each write to stdout or stderr, and `open
 * <path> <mode>`, `<path>: <text>`, and `close <path>` for an output file.
 *
 * @param {object} [options] Options: `outputs`, the names of the files that
 *   may be opened to write; `ttys`, the names of those that are terminals;
 *   `full`, the names of those each write to which fails (`ENOSPC`); and
 *   `isTTY` and `stderrIsTTY`, whether stdout and stderr are terminals.
 * @returns {{ events: Array<string>, output: RunOutput }} The log, and the
 *   output.
 */
function outputOf(options = {}) {
  const {
    outputs = [], ttys = [], full = [], isTTY = false, stderrIsTTY = false
  } = options;
  const events = /** @type {Array<string>} */ ([]);

  const io = {
    isTTY,
    columns:         isTTY ? 70 : null,
    stderrIsTTY,
    stderrColumns:   stderrIsTTY ? 70 : null,
    terminal:        {
      isPresent:       () => true,
      queryBackground: () => {
        events.push('query');
        return { r: 0, g: 0, b: 0 };
      }
    },
    write:           (fd, text) => events.push(`${fd}: ${text}`),
    openOutput:      (path, append) => {
      if (!outputs.includes(path)) {
        throw Object.assign(new Error('no such file'), { code: 'ENOENT' });
      }

      events.push(`open ${path} ${append ? 'append' : 'write'}`);

      return {
        write:   (text) => {
          if (full.includes(path)) {
            throw hostError('ENOSPC');
          }

          events.push(`${path}: ${text}`);
        },
        close:   () => events.push(`close ${path}`),
        isTTY:   ttys.includes(path),
        columns: ttys.includes(path) ? 60 : null
      };
    }
  };

  return { events, output: new RunOutput(new StandardStreams(io), 1000) };
}

/**
 * Makes a stream's defaults.
 *
 * @param {object} parts Their parts, as plain JS.
 * @returns {FabricRecord} The record.
 */
const defaultsOf = (parts) =>
  /** @type {FabricRecord} */ (JsValueUtil.toFabric(parts));

/** @type {object} Defaults with two palettes, told apart by the color. */
const EITHER = {
  width:    Symbol.for('none'),
  palettes: {
    dark:  { int: { color: 'red' } },
    light: { int: { color: 'blue' } }
  }
};

/**
 * Makes a print format from the keyword arguments of a `write()`.
 *
 * @param {object} [options] The arguments, as plain JS.
 * @returns {PrintFormat} The format, compact FVAL1.
 */
const formatOf = (options = {}) => PrintFormat.fromOptions(
  /** @type {FabricRecord} */ (JsValueUtil.toFabric({
    format: Symbol.for('fval1'), layout: Symbol.for('compact'), ...options
  })), null, 'print');

describe('openResultFile()', () => {
  test('gives the facts about the file, or about stdout for `-`', () => {
    const { output } = outputOf({ outputs: ['tty'], ttys: ['tty'] });
    const sink       = output.openResultFile('tty', false, false);

    expect(sink.isTerminal).toBe(true);
    expect(sink.columns).toBe(60);

    const toStdout = outputOf({ isTTY: true }).output
      .openResultFile('-', false, false);

    expect(toStdout.isTerminal).toBe(true);
    expect(toStdout.columns).toBe(70);
  });

  test('gives no terminal if it is to treat every output so', () => {
    const { output } = outputOf({ outputs: ['tty'], ttys: ['tty'] });
    const sink       = output.openResultFile('tty', false, true);

    expect(sink.isTerminal).toBe(false);
    expect(sink.columns).toBeNull();
  });

  test('throws for a file which cannot be opened, with the host\'s code', () => {
    const { output } = outputOf();

    expect(() => output.openResultFile('nowhere', false, false))
      .toThrow(new FlanRuntimeError('Cannot open file: ENOENT.'));
    expect(output.isOpen).toBe(false);
  });

  test('is an error the second time', () => {
    const { output } = outputOf();

    output.openResultFile('-', false, false);
    expect(output.isOpen).toBe(true);
    expect(() => output.openResultFile('-', false, false))
      .toThrow(FlanInternalError);
  });
});

describe('closing a standard stream', () => {
  test('closes a result file which is stdout, once `stdout` is', () => {
    const { events, output } = outputOf();
    const stdout             = /** @type {*} */ (output.streamFor(1).sink);
    const results            = output.openResultFile('-', false, false);

    results.printStr('a\n', null);
    expect(results.closed).toBe(false);
    stdout.close();
    expect(results.closed).toBe(true);
    output.finish();
    expect(events).toStrictEqual(['1: a\n']);
  });

  test('does not close a result file which is another, or for `stderr`', () => {
    for (const [path, fd] of [['out', 1], ['-', 2]]) {
      const { output } = outputOf({ outputs: ['out'] });
      const results    = output.openResultFile(
        /** @type {string} */ (path), false, false);

      /** @type {*} */ (output.streamFor(
        /** @type {number} */ (fd)).sink).close();
      expect(results.closed).toBe(false);
    }
  });
});

describe('what is held', () => {
  test('is stdout\'s text, written before a write to stderr and at the end', () => {
    const { events, output } = outputOf();
    const stdout             = output.streamFor(1).sink;
    const results            = output.openResultFile('-', false, false);

    stdout.printStr('a\n', null);
    results.printValue(new FabricInt(1n), formatOf());
    expect(events).toStrictEqual([]);
    output.streamFor(2).sink.printStr('b\n', null);
    stdout.printStr('c\n', null);
    output.finish();
    expect(events).toStrictEqual(['1: a\n1\n', '2: b\n', '1: c\n']);
  });

  test('is a result file\'s text, and stdout\'s is written at once', () => {
    const { events, output } = outputOf({ outputs: ['out'] });
    const stdout             = output.streamFor(1).sink;
    const results            = output.openResultFile('out', true, false);

    results.printStr('a\n', null);
    expect(events).toStrictEqual(['open out append']);
    stdout.printStr('b\n', null);
    results.printStr('c\n', null);
    output.finish();
    expect(events).toStrictEqual(
      ['open out append', 'out: a\n', '1: b\n', 'out: c\n', 'close out']);
  });

  test('is written before bytes, which are written at once', () => {
    for (const [path, name] of [['-', '1'], ['out', 'out']]) {
      const { events, output } = outputOf({ outputs: ['out'] });
      const results = /** @type {*} */ (
        output.openResultFile(path, false, false));

      results.printStr('a\n', null);
      results.writeBytes(Utf8.encode('b\n'));
      expect(events.slice(-2)).toStrictEqual([`${name}: a\n`, `${name}: b\n`]);
    }
  });

  test('is dropped when writing it fails, which names the file', () => {
    const { output } = outputOf({ outputs: ['out'], full: ['out'] });

    output.openResultFile('out', false, false).printStr('a\n', null);
    expect(() => output.flush())
      .toThrow(new FlanRuntimeError('Cannot write to `out`: ENOSPC.'));
    expect(() => output.flush()).not.toThrow();
  });
});

describe('streamFor()', () => {
  const value = new FabricArray([new FabricInt(1n), new FabricString('x')]);

  test('prints a value plain before it has defaults', () => {
    const { events, output } = outputOf();

    output.streamFor(2).sink.printValue(value, formatOf());
    expect(events).toStrictEqual(['2: [1,"x"]\n']);
  });

  test('asks the terminal once, for a value which needs one of two palettes', () => {
    const { events, output } = outputOf();
    const stdout             = output.streamFor(1);
    const stderr             = output.streamFor(2);

    stdout.setDefaults(defaultsOf(EITHER));
    stderr.setDefaults(defaultsOf(EITHER));
    stderr.sink.printStr('a\n', null);
    stderr.sink.printValue(value, formatOf({ palette: {} }));
    expect(events).toStrictEqual(['2: a\n', '2: [1,"x"]\n']);
    stderr.sink.printValue(value, formatOf());
    stdout.sink.printValue(value, formatOf());
    output.finish();
    expect(events.slice(2)).toStrictEqual([
      'query', '2: [\x1b[31m1\x1b[0m,"x"]\n', '1: [\x1b[31m1\x1b[0m,"x"]\n'
    ]);
  });

  test('asks nothing with one palette', () => {
    const { events, output } = outputOf();
    const stderr             = output.streamFor(2);

    stderr.setDefaults(defaultsOf(
      { ...EITHER, palettes: { light: { int: { color: 'blue' } } } }));
    stderr.sink.printValue(value, formatOf());
    expect(events).toStrictEqual(['2: [\x1b[34m1\x1b[0m,"x"]\n']);
  });
});

describe('endPartialLine()', () => {
  test('ends a line on the terminal where it was left', () => {
    const { events, output } = outputOf({ outputs: ['tty'], ttys: ['tty'] });

    output.openResultFile('tty', false, false).printStr('a', null);
    output.streamFor(2).sink.printStr('b', null);
    output.endPartialLine();
    output.finish();
    expect(events).toStrictEqual(
      ['open tty write', 'tty: a', '2: b', 'tty: \n', 'close tty']);
  });

  test('does nothing if `stderr` is closed, for there is no message', () => {
    const { events, output } = outputOf({ isTTY: true, stderrIsTTY: true });

    output.openResultFile('-', false, false).printStr('a', null);
    /** @type {*} */ (output.streamFor(2).sink).close();
    output.endPartialLine();
    output.finish();
    expect(events).toStrictEqual(['1: a']);
  });

  test('does nothing if every output is to be treated as not a terminal', () => {
    const { events, output } = outputOf({ isTTY: true });

    output.openResultFile('-', false, true).printStr('a', null);
    output.endPartialLine();
    output.finish();
    expect(events).toStrictEqual(['1: a']);
  });
});
