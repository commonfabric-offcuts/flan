import { Exit } from '@this/cli-common';
import {
  FabricArray, FabricBlob, FabricRecord, FabricString, FabricSymbol,
  IotaFactory
} from '@this/data-model';
import { FlanInternalError } from '@this/error';
import { FabricDataFormat } from '@this/std-builtins';
import { FabricOutputStream } from '@this/std-core';
import { PrintFormat } from '@this/std-print';
import { Utf8 } from '@this/util';

import { CommandLine } from '#p/CommandLine';
import { ResultFileSink } from '#p/ResultFileSink';

/**
 * Makes an I/O environment which logs what is done through it, in order:
 * `<fd>: <text>` for each write to stdout or stderr, and `open <path>
 * <mode>`, `<path>: <text>`, and `close <path>` for an output file.
 *
 * @param {Array<string>} events The log.
 * @param {object} [options] Options: `outputs`, the names of the files that
 *   may be written; `ttys`, the names of those that are terminals.
 * @returns {object} The I/O environment.
 */
function ioOf(events, options = {}) {
  const { outputs = [], ttys = [] } = options;

  return {
    version:    'test',
    argv:       ['fvi'],
    isTTY:      false,
    columns:    null,
    env:        {},
    write:      (fd, text) => events.push(`${fd}: ${text}`),
    openSource: () => {
      throw new Error('Cannot open file: ENOENT.');
    },
    openOutput: (path, append) => {
      if (!outputs.includes(path)) {
        throw new Error('Cannot open file: ENOENT.');
      }

      events.push(`open ${path} ${append ? 'append' : 'write'}`);

      return {
        write:   (text) => events.push(`${path}: ${text}`),
        close:   () => events.push(`close ${path}`),
        isTTY:   ttys.includes(path),
        columns: ttys.includes(path) ? 60 : null
      };
    }
  };
}

/**
 * Makes a sink for a command line, its output not yet open.
 *
 * @param {Array<string>} args The arguments.
 * @param {object} io The I/O environment.
 * @returns {ResultFileSink} The sink.
 */
function sinkOf(args, io) {
  return new ResultFileSink(io, CommandLine.parse(args, io), 1000, null);
}

describe('ResultFileSink', () => {
  test('opens the output only when asked, and gives the resolved options record', () => {
    const events = [];
    const io     = ioOf(events, { outputs: ['out'] });
    const sink   = sinkOf(['--write-format=compact', '--write-to=out'], io);

    expect(events).toStrictEqual([]);

    const record = sink.open();

    expect(events).toStrictEqual(['open out write']);
    expect(record).toBeInstanceOf(FabricRecord);
    expect(record.getElseNull(PrintFormat.KEY_FORMAT))
      .toStrictEqual(new FabricSymbol('fval1'));
    expect(record.getElseNull(PrintFormat.KEY_INCREMENTAL_WRITES)?.value)
      .toBe(false);
  });

  test('resolves `--incremental-writes` and the terminal facts by the output', () => {
    const io     = ioOf([], { outputs: ['tty'], ttys: ['tty'] });
    const sink   = sinkOf(
      ['--write-to=tty', '--tty={ color: @none, width: @none }'], io);
    const record = sink.open();

    expect(record.getElseNull(PrintFormat.KEY_INCREMENTAL_WRITES)?.value)
      .toBe(true);
    expect(sink.isTerminal).toBe(true);
    expect(sink.columns).toBe(60);
  });

  test('reports an output that cannot be opened as a usage error', () => {
    const events = [];
    const sink   = sinkOf(['--write-to=nowhere'], ioOf(events));

    expect(() => sink.open()).toThrow(Exit);
    expect(events).toStrictEqual([
      '2: fvi: --write-to: nowhere: Cannot open file: ENOENT.\n'
        + 'Try `fvi --help`.\n'
    ]);
  });

  test('is an ordinary output stream\'s print sink: written to as any stream is', () => {
    const events = [];
    const io     = ioOf(events, { outputs: ['out'] });
    const sink   = sinkOf(['--write-to=out'], io);

    sink.open();

    const stream = new FabricOutputStream(
      new IotaFactory().makeIota('resultFile'), sink);
    const value  = new FabricArray([new FabricString('x')]);

    stream._model_printStr(new FabricString('a\n'));
    FabricDataFormat.writeTo('fvj1', stream, value, null);
    stream._model_writeBytes(new FabricBlob(Utf8.encode('b\n')));
    sink.finish();

    expect(events.slice(1).join('')).toBe(
      'out: a\nfvj1:["x"]\nout: b\nclose out');
  });

  test('writes nothing, and gives no facts, before the output is open', () => {
    const sink = sinkOf([], ioOf([]));

    expect(() => sink.printStr('x', null)).toThrow(FlanInternalError);
    expect(() => sink.isTerminal).toThrow(FlanInternalError);
    expect(() => sink.output).toThrow(FlanInternalError);
    sink.flush();
    sink.finish();
  });
});
