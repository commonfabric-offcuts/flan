import { FlanRuntimeError } from '@this/error';
import { Utf8 } from '@this/util';
import { hostError } from 'flan-tester/unit/hostError.js';

import { Exit } from '#x/Exit';
import { OutputBuffer } from '#x/OutputBuffer';
import { StandardStreams } from '#x/StandardStreams';

/**
 * Makes a host's I/O environment which logs what is done through it, in
 * order: `<fd>: <text>` for each write, of text or bytes, and `exit
 * <status>` for an exit, which then throws {@link Exit}, as a process's exit
 * does not return.
 *
 * @param {Array<string>} events The log.
 * @param {object} [options] Options: `failing`, the error code each write
 *   to a stream fails with, by the stream (`{ 1: 'EPIPE' }`); `closing`, the
 *   same for closes, without which the host has no `closeOutput()`; and
 *   `exits`, whether the host has an `exit()` (by default, it does).
 * @returns {object} The I/O environment.
 */
function hostOf(events, options = {}) {
  const { failing = {}, closing = null, exits = true } = options;
  const write = (/** @type {number} */ fd, /** @type {*} */ data) => {
    const code = failing[fd];

    if (code !== undefined) {
      throw hostError(code);
    }

    events.push(
      `${fd}: ${(typeof data === 'string') ? data : Utf8.decode(data)}`);
  };

  const exit = (/** @type {number} */ status) => {
    events.push(`exit ${status}`);
    throw new Exit(status);
  };

  const closeOutput = (/** @type {number} */ fd) => {
    events.push(`close ${fd}`);

    if (closing[fd] !== undefined) {
      throw hostError(closing[fd]);
    }
  };

  return {
    write,
    writeBytes: write,
    ...(exits ? { exit } : {}),
    ...((closing === null) ? {} : { closeOutput })
  };
}

/**
 * Makes an instance over a host, holding back stdout's text in a buffer, as
 * a tool does.
 *
 * @param {object} host The host's I/O environment.
 * @returns {{ streams: StandardStreams, buffer: OutputBuffer }} The
 *   instance, and the buffer.
 */
function holdingOver(host) {
  const streams = new StandardStreams(host);
  const buffer  = new OutputBuffer((text) => streams.write(1, text), 100);

  streams.holdBack(() => buffer.flush());

  return { streams, buffer };
}

/**
 * Gets what a function throws.
 *
 * @param {() => void} run The function.
 * @returns {*} What it threw.
 */
function thrownBy(run) {
  try {
    run();
  } catch (e) {
    return e;
  }

  throw new Error('Nothing was thrown.');
}

/**
 * Gets the status of the {@link Exit} a function throws, as a host's
 * `exit()` from {@link hostOf} does.
 *
 * @param {() => void} run The function.
 * @returns {number} The status.
 */
function exitStatusOf(run) {
  const thrown = thrownBy(run);

  expect(thrown).toBeInstanceOf(Exit);

  return thrown.status;
}

describe('write() and writeBytes()', () => {
  test('write to stdout and stderr through the host', () => {
    const events      = [];
    const { streams } = holdingOver(hostOf(events));

    streams.write(1, 'a\n');
    streams.writeBytes(2, Utf8.encode('b\n'));

    expect(events).toStrictEqual(['1: a\n', '2: b\n']);
  });

  test('report a write which fails as `IoFailed`, named for the stream, with the host\'s error code', () => {
    const streams =
      new StandardStreams(hostOf([], { failing: { 1: 'EBADF', 2: 'EIO' } }));
    const out     = thrownBy(() => streams.write(1, 'a'));
    const err     = thrownBy(() => streams.writeBytes(2, Utf8.encode('b')));

    expect(out).toBeInstanceOf(FlanRuntimeError);
    expect(out.problem).toStrictEqual({
      name:  'IoFailed',
      facts: {
        operation: 'write', code: 'EBADF', path: null, objectName: 'stdout'
      }
    });
    expect(out.message).toBe('Cannot write to `stdout`: EBADF.');
    expect(err.message).toBe('Cannot write to `stderr`: EIO.');
  });

  test('end the run at once, with status 141, at a write which finds the reader gone', () => {
    for (const fd of [1, 2]) {
      const events  = [];
      const streams =
        new StandardStreams(hostOf(events, { failing: { [fd]: 'EPIPE' } }));

      expect(exitStatusOf(() => streams.write(fd, 'a'))).toBe(141);
      expect(events).toStrictEqual(['exit 141']);
    }
  });

  test('report the reader\'s going away as any other failure, where the host cannot exit', () => {
    const streams = new StandardStreams(
      hostOf([], { failing: { 1: 'EPIPE' }, exits: false }));

    expect(() => streams.write(1, 'a'))
      .toThrow(new FlanRuntimeError('Cannot write to `stdout`: EPIPE.'));
  });

  test('give a `FlanError`, or the engine\'s own error, which the host throws, as it is', () => {
    for (const error of [
      new RangeError('Maximum call stack size exceeded'),
      FlanRuntimeError.streamClosed('stdout', false)
    ]) {
      const streams = new StandardStreams({
        write: () => { throw error; }, exit: () => null
      });

      expect(thrownBy(() => streams.write(1, 'a'))).toBe(error);
    }
  });
});

describe('writeAfterHeld() and writeBytesAfterHeld()', () => {
  test('write out the output held back first', () => {
    const events              = [];
    const { streams, buffer } = holdingOver(hostOf(events));

    buffer.write('a\n');
    streams.writeAfterHeld(2, 'b\n');
    buffer.write('c\n');
    streams.writeBytesAfterHeld(2, Utf8.encode('d\n'));

    expect(events).toStrictEqual(['1: a\n', '2: b\n', '1: c\n', '2: d\n']);
  });

  test('still write, to a stream still there, what waited on the output held back which found its reader gone', () => {
    for (const write of [
      (streams) => streams.writeAfterHeld(2, 'after\n'),
      (streams) => streams.writeBytesAfterHeld(2, Utf8.encode('after\n'))
    ]) {
      const events              = [];
      const { streams, buffer } =
        holdingOver(hostOf(events, { failing: { 1: 'EPIPE' } }));

      buffer.write('a\n');
      expect(exitStatusOf(() => write(streams))).toBe(141);
      expect(events).toStrictEqual(['2: after\n', 'exit 141']);
    }
  });

  test('do not write what waited to the stream whose reader is gone', () => {
    const events              = [];
    const { streams, buffer } =
      holdingOver(hostOf(events, { failing: { 1: 'EPIPE' } }));

    buffer.write('a\n');
    expect(exitStatusOf(() => streams.writeAfterHeld(1, 'b\n'))).toBe(141);
    expect(events).toStrictEqual(['exit 141']);
  });

  test('end the run once, where what waited cannot be written either', () => {
    const events              = [];
    const { streams, buffer } =
      holdingOver(hostOf(events, { failing: { 1: 'EPIPE', 2: 'EPIPE' } }));

    buffer.write('a\n');
    expect(exitStatusOf(() => streams.writeAfterHeld(2, 'b\n'))).toBe(141);
    expect(events).toStrictEqual(['exit 141']);
  });

  test('are the writes of `io`, which has the rest of the host\'s I/O environment', () => {
    const events              = [];
    const host                = { ...hostOf(events), version: 'v' };
    const { streams, buffer } = holdingOver(host);

    buffer.write('a\n');
    streams.io.write(2, 'b\n');
    buffer.write('c\n');
    streams.io.writeBytes(1, Utf8.encode('d\n'));

    expect(events).toStrictEqual(['1: a\n', '2: b\n', '1: c\n', '1: d\n']);
    expect(streams.io.version).toBe('v');
    expect(new StandardStreams({ write: () => null }).io.writeBytes)
      .toBeUndefined();
  });
});

describe('writeMessage()', () => {
  /**
   * Writes a message after text held back for stdout.
   *
   * @param {{ [fd: number]: string }} failing The error code each write to a
   *   stream fails with, by the stream.
   * @param {(streams: StandardStreams) => void} [endLine] What ends the line
   *   before the message.
   * @returns {{ written: Array<string>, thrown: ?string }} What was written, as
   *   `<fd>: <text>`, and the message of what was thrown, or `null` for
   *   nothing.
   */
  function messageAfterHeld(failing, endLine = () => { /* Nothing. */ }) {
    /** @type {Array<string>} */
    const written = [];
    let   held    = 'held';
    let   thrown  = null;
    const streams = new StandardStreams({
      write: (/** @type {number} */ fd, /** @type {string} */ text) => {
        if (failing[fd] !== undefined) {
          throw hostError(failing[fd]);
        }

        written.push(`${fd}: ${text}`);
      }
    });

    streams.holdBack(() => {
      const text = held;

      held = '';

      if (text !== '') {
        streams.write(1, text);
      }
    });

    streams.endLineBy(() => endLine(streams));

    try {
      streams.io.writeMessage('message\n');
    } catch (e) {
      thrown = /** @type {Error} */ (e).message;
    }

    return { written, thrown };
  }

  test('writes out the output held back, ends the line, and writes the message', () => {
    expect(messageAfterHeld({}, (streams) => streams.write(2, '\n')))
      .toStrictEqual({
        written: ['1: held', '2: \n', '2: message\n'], thrown: null
      });
  });

  test('writes the message, and then throws the failure, where the output held back can\'t be written', () => {
    expect(messageAfterHeld({ 1: 'ENOSPC' },
      (streams) => streams.write(2, '\n')))
      .toStrictEqual({
        written: ['2: \n', '2: message\n'],
        thrown:  'Cannot write to `stdout`: ENOSPC.'
      });
  });

  test('throws the failure of the message\'s own write, if that fails too', () => {
    expect(messageAfterHeld({ 1: 'ENOSPC', 2: 'EIO' }))
      .toStrictEqual({
        written: [], thrown: 'Cannot write to `stderr`: EIO.'
      });
  });
});

describe('closeStderr()', () => {
  test('makes a write to stderr write nothing, and not fail', () => {
    const events  = /** @type {Array<string>} */ ([]);
    const streams = new StandardStreams(hostOf(events, { failing: { 2: 'EIO' } }));

    expect(streams.isStderrClosed).toBe(false);
    streams.closeStderr();
    expect(streams.isStderrClosed).toBe(true);
    streams.write(2, 'a');
    streams.writeBytes(2, Utf8.encode('b'));
    streams.io.write(2, 'c');
    streams.write(1, 'd');
    expect(events).toStrictEqual(['1: d']);
  });

  test('leaves a write which failed unreported, with the same status', () => {
    const events             = /** @type {Array<string>} */ ([]);
    const { streams, buffer } =
      holdingOver(hostOf(events, { failing: { 1: 'EIO' } }));

    const status = streams.run(() => {
      buffer.write('a');
      streams.closeStderr();
      return 0;
    }, () => buffer.flush());

    expect(status).toBe(1);
    expect(events).toStrictEqual([]);
  });
});

describe('endingStatusOf()', () => {
  test('gives an `Exit`\'s status', () => {
    expect(new StandardStreams(hostOf([])).endingStatusOf(new Exit(2)))
      .toBe(2);
  });

  test('reports a write which failed on stderr, with no location, and gives 1', () => {
    const events  = [];
    const streams = new StandardStreams(hostOf(events));
    const failure = FlanRuntimeError.ioFailed(
      'write', 'EBADF', { objectName: 'stdout' });

    expect(streams.endingStatusOf(failure)).toBe(1);
    expect(events).toStrictEqual(['2: Cannot write to `stdout`: EBADF.\n']);
  });

  test('gives 1 where the report cannot be written either', () => {
    const streams =
      new StandardStreams(hostOf([], { failing: { 2: 'EBADF' } }));
    const failure = FlanRuntimeError.ioFailed(
      'write', 'EBADF', { objectName: 'stderr' });

    expect(streams.endingStatusOf(failure)).toBe(1);
  });

  test('throws anything else again', () => {
    const streams = new StandardStreams(hostOf([]));
    const error   = FlanRuntimeError.streamClosed('stdout', false);

    expect(thrownBy(() => streams.endingStatusOf(error))).toBe(error);
  });
});

describe('end()', () => {
  const failureOf = (/** @type {string} */ path) =>
    FlanRuntimeError.ioFailed('close', 'EIO', { path }).message;

  test('closes stdout, and then stderr, and gives the status', () => {
    const events  = [];
    const streams = new StandardStreams(hostOf(events, { closing: {} }));

    expect(streams.end(3)).toBe(3);
    expect(events).toStrictEqual(['close 1', 'close 2']);
  });

  test('does nothing for a host which can\'t close them', () => {
    const events = [];

    expect(new StandardStreams(hostOf(events)).end(3)).toBe(3);
    expect(events).toStrictEqual([]);
  });

  test('reports each noted failure, in order, after the output held back, and gives 1', () => {
    const events              = [];
    const { streams, buffer } = holdingOver(hostOf(events, { closing: {} }));

    buffer.write('a');
    streams.endLineBy(() => buffer.write('\n'));
    streams.noteUnhandled([failureOf('x'), failureOf('y')]);
    streams.noteUnhandled([failureOf('z')]);
    expect(streams.end(3)).toBe(1);
    expect(events.join('|').replaceAll('\n', '~')).toBe(
      '1: a|1: ~|2: Cannot close `x`: EIO.~|1: ~|2: Cannot close `y`: EIO.~'
        + '|1: ~|2: Cannot close `z`: EIO.~|close 1|close 2');
  });

  test.each([
    [{ 1: 'EIO' }, ['close 1', '2: Cannot close `stdout`: EIO.\n', 'close 2']],
    [{ 2: 'EIO' }, ['close 1', 'close 2']]
  ])('gives 1 where a stream can\'t be closed, as for %j', (closing, wanted) => {
    const events = [];

    expect(new StandardStreams(hostOf(events, { closing })).end(0)).toBe(1);
    expect(events).toStrictEqual(wanted);
  });

  test('takes a stream which isn\'t open as closed, unless it was written to', () => {
    const closing = { 1: 'EBADF', 2: 'EBADF' };
    const streams = new StandardStreams(hostOf([], { closing }));

    streams.write(1, '');
    expect(streams.end(0)).toBe(0);

    for (const fd of [1, 2]) {
      const written = new StandardStreams(hostOf([], { closing }));

      written.write(fd, 'x');
      expect(written.end(0)).toBe(1);
    }
  });

  test('writes no message once `stderr` is closed, or where it can\'t be written, and still gives 1', () => {
    const events = [];
    const closed = new StandardStreams(hostOf(events, { closing: {} }));
    const broken = new StandardStreams(
      hostOf(events, { closing: {}, failing: { 2: 'EBADF' } }));

    closed.closeStderr();

    for (const streams of [closed, broken]) {
      streams.noteUnhandled([failureOf('x')]);
      expect(streams.end(0)).toBe(1);
    }

    expect(events).toStrictEqual(['close 1', 'close 2', 'close 1', 'close 2']);
  });
});

describe('run()', () => {
  test('ends the run however it ends, and gives its status', () => {
    const events  = [];
    const streams = new StandardStreams(hostOf(events));
    const finish  = () => events.push('finish');

    expect(streams.run(() => 3, finish)).toBe(3);
    expect(streams.run(() => { throw new Exit(2); }, finish)).toBe(2);
    expect(events).toStrictEqual(['finish', 'finish']);
  });

  test('reports a write which fails as the run ends, and gives 1', () => {
    const events              = [];
    const { streams, buffer } =
      holdingOver(hostOf(events, { failing: { 1: 'EBADF' } }));

    expect(streams.run(() => {
      buffer.write('a\n');
      return 0;
    }, () => buffer.flush())).toBe(1);
    expect(events).toStrictEqual(['2: Cannot write to `stdout`: EBADF.\n']);
  });

  test('ends the output last, after the report of a write which failed', () => {
    const events              = [];
    const { streams, buffer } =
      holdingOver(hostOf(events, { failing: { 1: 'ENOSPC' }, closing: {} }));

    expect(streams.run(() => {
      buffer.write('a\n');
      return 3;
    }, () => {
      streams.noteUnhandled([
        FlanRuntimeError.ioFailed('close', 'EIO', { path: 'x' }).message
      ]);
      buffer.flush();
    })).toBe(1);
    expect(events).toStrictEqual([
      '2: Cannot write to `stdout`: ENOSPC.\n',
      '2: Cannot close `x`: EIO.\n', 'close 1', 'close 2'
    ]);
  });
});
