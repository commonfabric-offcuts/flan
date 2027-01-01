import { FabricBlob } from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { Utf8 } from '@this/util';
import { hostError } from 'flan-tester/unit/hostError.js';

import { InputStreamState } from '#p/InputStreamState';
import { RewindableState } from '#p/RewindableState';

/**
 * Makes a byte source over `bytes`, yielding at most `chunk` bytes per read
 * and recording how many bytes were requested and delivered on each call.
 *
 * @param {Array<number>|Uint8Array} bytes The bytes.
 * @param {number} [chunk] Maximum bytes delivered per `read()`.
 * @returns {{ source: import('#p/InputStreamState').ByteSource,
 *   reads: Array<number>, delivered: Array<number>,
 *   getClosed: () => boolean }} The source and counters.
 */
const sourceOver = (bytes, chunk = Infinity) => {
  const all       = Uint8Array.from(bytes);
  const reads     = [];
  const delivered = [];
  let   at        = 0;
  let   closed    = false;

  const source = {
    read: (buffer) => {
      const count = Math.min(buffer.length, all.length - at, chunk);

      reads.push(buffer.length);
      delivered.push(count);
      buffer.set(all.subarray(at, at + count));
      at += count;

      return count;
    },
    close: () => {
      closed = true;
    }
  };

  return { source, reads, delivered, getClosed: () => closed };
};

/**
 * Wraps UTF-8 text or raw bytes in a `RewindableState`.
 *
 * @param {string|Uint8Array|Array<number>} input The input.
 * @param {number} [chunk] Maximum bytes per underlying source read.
 * @param {?string} [path] Optional stream name.
 * @returns {RewindableState} The rewindable state.
 */
const rewindableOver = (input, chunk = Infinity, path = 'stdin') => {
  const bytes   = (typeof input === 'string')
    ? Utf8.encode(input)
    : Uint8Array.from(input);
  const wrapped = new InputStreamState(sourceOver(bytes, chunk).source);

  return new RewindableState(wrapped, path);
};

/**
 * Decodes a `FabricBlob` as UTF-8 text.
 *
 * @param {?FabricBlob} blob The blob.
 * @returns {string} The decoded string.
 */
const blobText = (blob) => {
  expect(blob).toBeInstanceOf(FabricBlob);

  return Utf8.decode(/** @type {FabricBlob} */ (blob).value);
};

/**
 * Runs a read action and summarizes either its value or its error kind and
 * message, for cross-chunk-size comparison.
 *
 * @param {() => *} fn The action.
 * @returns {{ ok: true, value: * } | { ok: false, kind: string,
 *   message: string }} The summary.
 */
const tryRead = (fn) => {
  try {
    return { ok: true, value: fn() };
  } catch (e) {
    const err = /** @type {Error} */ (e);

    return { ok: false, kind: err.name, message: err.message };
  }
};

/**
 * Runs `fn` against `input` across six underlying chunk sizes (`1`, `2`, `3`,
 * `7`, `64`, `65536`), asserting every chunk size produces the exact same
 * result, and returns that result.
 *
 * @param {string|Uint8Array|Array<number>} input The input.
 * @param {(state: RewindableState) => *} fn The scenario to run.
 * @returns {*} The scenario result.
 */
const acrossChunkSizes = (input, fn) => {
  const sizes   = [1, 2, 3, 7, 64, 65536];
  const results = sizes.map((size) => fn(rewindableOver(input, size)));

  for (let i = 1; i < results.length; i++) {
    expect(results[i]).toStrictEqual(results[0]);
  }

  return results[0];
};

describe('InputStreamState helpers', () => {
  test('`readSome()` takes buffered bytes or at most one underlying read', () => {
    const { source, delivered } = sourceOver(Utf8.encode('abcdef'), 2);
    const state = new InputStreamState(source);
    const buf   = new Uint8Array(64);

    expect(state.readSome(buf, 'tty')).toBe(2);
    expect(Utf8.decode(buf.subarray(0, 2))).toBe('ab');
    expect(delivered).toStrictEqual([2]);

    expect(state.readSome(new Uint8Array(0), 'tty')).toBe(0);
    expect(delivered).toStrictEqual([2]);

    expect(state.readSome(buf, 'tty')).toBe(2);
    expect(Utf8.decode(buf.subarray(0, 2))).toBe('cd');
    expect(state.readSome(buf, 'tty')).toBe(2);
    expect(Utf8.decode(buf.subarray(0, 2))).toBe('ef');
    expect(state.readSome(buf, 'tty')).toBe(0);
  });

  test('`readSome()` returns already-buffered bytes without extra source reads', () => {
    const { source, reads } = sourceOver(Utf8.encode('abcdef'));
    const state = new InputStreamState(source);

    expect(state.readByte('in')).toBe(0x61);
    expect(reads.length).toBe(1);

    const buf = new Uint8Array(3);

    expect(state.readSome(buf, 'in')).toBe(3);
    expect(Utf8.decode(buf)).toBe('bcd');
    expect(reads.length).toBe(1);

    expect(state.readSome(buf, 'in')).toBe(2);
    expect(Utf8.decode(buf.subarray(0, 2))).toBe('ef');
    expect(reads.length).toBe(1);
  });
});

describe('RewindableState', () => {
  test('validates constructor and `mark()` arguments', () => {
    expect(() => new RewindableState(/** @type {*} */ (null)))
      .toThrow(FlanArgError);

    const state = rewindableOver('abc');

    expect(() => state.mark(-1)).toThrow(FlanArgError);
    expect(() => state.mark(1.5)).toThrow(FlanArgError);
    expect(() => state.mark(Number.NaN)).toThrow(FlanArgError);
    expect(() => state.mark(/** @type {*} */ ('5'))).toThrow(FlanArgError);
  });

  test('unmarked wrapper retains zero history bytes and pulls lazily', () => {
    const { source, reads } = sourceOver(Utf8.encode('hello world'));
    const wrapped = new InputStreamState(source);
    const state   = new RewindableState(wrapped, 'in');

    expect(reads).toStrictEqual([]);
    expect(state.historyBytes).toBe(0);

    expect(blobText(state.readAll('in'))).toBe('hello world');
    expect(state.historyBytes).toBe(0);
    expect(state.historyBlockCount).toBe(0);
  });

  test('never blocks past one underlying read on a terminal-like source', () => {
    const { source, delivered } = sourceOver(Utf8.encode('hi\nthere\n'), 3);
    const wrapped = new InputStreamState({ ...source, isTerminal: true });
    const state   = new RewindableState(wrapped, 'tty');

    expect(state.isTerminal).toBe(true);
    expect(state.source).toBe(wrapped.source);

    const m = state.mark();

    expect(blobText(state.readSomeBlob(64, 'tty'))).toBe('hi\n');
    expect(delivered).toStrictEqual([3]);

    state.rewind(m);
    expect(blobText(state.readSomeBlob(64, 'tty'))).toBe('hi\n');
    expect(delivered).toStrictEqual([3]);

    state.release(m);
    expect(blobText(state.readAll('tty'))).toBe('there\n');
    expect(state.historyBytes).toBe(0);
  });

  test('counts locations from its own start when wrapping a partly-read stream', () => {
    const wrapped = new InputStreamState(
      sourceOver([0x31, 0x0a, 0xff]).source);

    expect(wrapped.readBytes(2, 'stdin')?.value.length).toBe(2);

    const state = new RewindableState(wrapped, 'stdin');

    expect(state.location).toStrictEqual({ byte: 0, line: 1, column: 1 });
    expect([...state.readAll('stdin').value]).toStrictEqual([0xff]);
    expect(state.location).toStrictEqual({ byte: 1, line: 1, column: 2 });
  });

  test('tracks `location` across UTF-8, split CRLF, rewinds, and closing', () => {
    // 'aé\r\nb\rc': 'é' is 2 bytes (1 column); split '\r\n' is 1 line break.
    const state = rewindableOver('a\u00e9\r\nb\rc');

    expect(state.location).toStrictEqual({ byte: 0, line: 1, column: 1 });
    expect(state.readByte('in')).toBe(0x61);
    expect(state.location).toStrictEqual({ byte: 1, line: 1, column: 2 });

    expect(blobText(state.readBytes(2, 'in'))).toBe('\u00e9');
    expect(state.location).toStrictEqual({ byte: 3, line: 1, column: 3 });

    expect(state.readByte('in')).toBe(0x0d);
    expect(state.location).toStrictEqual({ byte: 4, line: 2, column: 1 });

    const afterCR = state.mark();

    expect(state.readByte('in')).toBe(0x0a);
    expect(state.location).toStrictEqual({ byte: 5, line: 2, column: 1 });
    expect(state.readByte('in')).toBe(0x62);
    expect(state.location).toStrictEqual({ byte: 6, line: 2, column: 2 });

    // Rewinding right after '\r' restores `#afterCR`, keeping line 2 on '\n'.
    state.rewind(afterCR);
    expect(state.location).toStrictEqual({ byte: 4, line: 2, column: 1 });
    expect(state.readByte('in')).toBe(0x0a);
    expect(state.location).toStrictEqual({ byte: 5, line: 2, column: 1 });
    state.release(afterCR);

    state.close();
    expect(state.location).toStrictEqual({ byte: 5, line: 2, column: 1 });
  });

  test('mark stays live across repeated rewinds and invalidates later marks', () => {
    const state = rewindableOver('abcdef');
    const m1    = state.mark();

    expect(m1.position).toBe(0);
    expect(m1.isLive).toBe(true);
    expect(blobText(state.readBytes(2, 'in'))).toBe('ab');

    const m2 = state.mark();

    expect(m2.position).toBe(2);
    expect(m2.isLive).toBe(true);
    expect(blobText(state.readBytes(2, 'in'))).toBe('cd');

    const revBefore = state.revision;

    state.rewind(m1);
    expect(state.revision).toBeGreaterThan(revBefore);
    expect(m1.isLive).toBe(true);
    expect(m2.isLive).toBe(false);
    expect(() => state.rewind(m2))
      .toThrow(new FlanRuntimeError('Cannot rewind to a released mark.'));

    expect(blobText(state.readBytes(3, 'in'))).toBe('abc');
    state.rewind(m1);
    expect(blobText(state.readBytes(4, 'in'))).toBe('abcd');
    state.release(m1);
    state.release(m1);
    expect(m1.isLive).toBe(false);
    expect(() => state.rewind(m1))
      .toThrow(new FlanRuntimeError('Cannot rewind to a released mark.'));
    // Unconsumed replay tail stays until read past.
    expect(blobText(state.readAll('in'))).toBe('ef');
    expect(state.historyBytes).toBe(0);
  });

  test('two marks at the same position survive rewinding to the first', () => {
    const state = rewindableOver('abcd');
    const m1    = state.mark();
    const m2    = state.mark();

    expect(blobText(state.readBytes(2, 'in'))).toBe('ab');
    state.rewind(m1);
    expect(m1.isLive).toBe(true);
    expect(m2.isLive).toBe(true);
    expect(blobText(state.readBytes(3, 'in'))).toBe('abc');
    state.rewind(m2);
    expect(blobText(state.readAll('in'))).toBe('abcd');
    state.release(m1);
    state.release(m2);
    expect(state.historyBytes).toBe(0);
  });

  test('rewinding after EOF replays history and hits EOF cleanly', () => {
    const state = rewindableOver('xyz');
    const m     = state.mark();

    expect(blobText(state.readAll('in'))).toBe('xyz');
    expect(state.readByte('in')).toBeNull();
    state.rewind(m);
    expect(blobText(state.readAll('in'))).toBe('xyz');
    expect(state.readByte('in')).toBeNull();
    state.release(m);
  });

  test('closing wrapper closes wrapped stream and invalidates live marks', () => {
    const { source, getClosed } = sourceOver(Utf8.encode('abcdef'));
    const wrapped = new InputStreamState(source);
    const state   = new RewindableState(wrapped, 'in');
    const m       = state.mark();

    expect(blobText(state.readBytes(3, 'in'))).toBe('abc');
    expect(state.historyBytes).toBeGreaterThan(0);

    state.close();
    expect(state.closed).toBe(true);
    expect(wrapped.closed).toBe(true);
    expect(getClosed()).toBe(true);
    expect(m.isLive).toBe(false);
    expect(state.historyBytes).toBe(0);
    expect(state.location).toStrictEqual({ byte: 3, line: 1, column: 4 });

    const closedErr = new FlanRuntimeError(
      'Cannot read from `in`: it is closed.');

    expect(() => state.mark(10, 'in')).toThrow(closedErr);
    expect(() => state.rewind(m, 'in')).toThrow(closedErr);
    expect(() => state.readByte('in')).toThrow(closedErr);
    state.release(m);
    state.close();
  });

  test('closing wrapped stream externally closes wrapper and frees history', () => {
    const wrapped = new InputStreamState(
      sourceOver(Utf8.encode('abcdef')).source);
    const state = new RewindableState(wrapped, 'in');
    const m     = state.mark();

    expect(blobText(state.readBytes(3, 'in'))).toBe('abc');
    expect(state.historyBytes).toBeGreaterThan(0);

    wrapped.close();
    expect(state.closed).toBe(true);
    expect(m.isLive).toBe(false);
    expect(state.location).toStrictEqual({ byte: 3, line: 1, column: 4 });

    expect(() => state.readByte('in')).toThrow(
      new FlanRuntimeError('Cannot read from `in`: it is closed.'));
    expect(state.historyBytes).toBe(0);
    expect(() => state.mark(Infinity, 'in')).toThrow(
      new FlanRuntimeError('Cannot read from `in`: it is closed.'));
    expect(() => state.rewind(m, 'in')).toThrow(
      new FlanRuntimeError('Cannot read from `in`: it is closed.'));
  });

  test('wrapping an already-closed stream starts closed', () => {
    const wrapped = new InputStreamState(sourceOver([1, 2, 3]).source);

    wrapped.close();

    const state = new RewindableState(wrapped, 'in');

    expect(state.closed).toBe(true);
    expect(state.location).toStrictEqual({ byte: 0, line: 1, column: 1 });
    expect(() => state.mark(Infinity, 'in')).toThrow(
      new FlanRuntimeError('Cannot read from `in`: it is closed.'));
  });

  test('propagates host I/O errors with stream path', () => {
    const wrapped = new InputStreamState({
      read: () => {
        throw hostError('EIO');
      }
    });
    const state = new RewindableState(wrapped, 'disk.dat');

    expect(() => state.readByte('disk.dat')).toThrow(
      new FlanRuntimeError('Cannot read from `disk.dat`: EIO.'));
  });

  test('byte reads enforce exact `maxBytes` across chunk sizes without losing peeked byte', () => {
    const out = acrossChunkSizes('abcdef', (state) => {
      const m  = state.mark(5);
      const b0 = blobText(state.readBytes(5, 'stdin'));
      const e1 = tryRead(() => state.readByte('stdin'));

      state.rewind(m);

      const e2 = tryRead(() => state.readBytes(6, 'stdin'));
      const b1 = blobText(state.readBytes(5, 'stdin'));

      state.release(m);

      const b2 = state.readByte('stdin');
      const b3 = state.readByte('stdin');

      return { b0, e1, e2, b1, b2, b3 };
    });

    expect(out).toStrictEqual({
      b0: 'abcde',
      e1: {
        ok:      false,
        kind:    'FlanRuntimeError',
        message: "Cannot read past a mark's limit of 5 bytes."
      },
      e2: {
        ok:      false,
        kind:    'FlanRuntimeError',
        message: "Cannot read past a mark's limit of 5 bytes."
      },
      b1: 'abcde',
      b2: 0x66,
      b3: null
    });
  });

  test('`maxBytes: 0` fails on any remaining byte and succeeds at EOF', () => {
    const out = acrossChunkSizes('ab', (state) => {
      const m  = state.mark(0);
      const e1 = tryRead(() => state.readByte('stdin'));

      state.release(m);

      const a  = state.readByte('stdin');
      const b  = state.readByte('stdin');
      const m2 = state.mark(0);
      const e2 = state.readByte('stdin');

      state.release(m2);

      return { e1, a, b, e2 };
    });

    expect(out).toStrictEqual({
      e1: {
        ok:      false,
        kind:    'FlanRuntimeError',
        message: "Cannot read past a mark's limit of 0 bytes."
      },
      a:  0x61,
      b:  0x62,
      e2: null
    });
  });

  test('`peekAt` and `consume` enforce limits and compute `utf8ErrorAt` cleanly', () => {
    const state = rewindableOver([0x61, 0x0a, 0xff, 0x62]);
    const m     = state.mark(3);
    const v1    = state.peekAt(0, 10, 'stdin');

    expect(v1).not.toBeNull();
    expect([...(/** @type {Uint8Array} */ (v1))])
      .toStrictEqual([0x61, 0x0a, 0xff]);
    expect(state.utf8ErrorAt(2, 'stdin').message)
      .toBe('stdin:2:1: Invalid UTF-8 byte sequence at byte 2.');
    expect(() => state.peekAt(3, 1, 'stdin'))
      .toThrow("Cannot read past a mark's limit of 3 bytes.");

    state.consume(2, 'a\n');
    expect(state.location).toStrictEqual({ byte: 2, line: 2, column: 1 });
    state.release(m);
    expect([...state.readAll('stdin').value]).toStrictEqual([0xff, 0x62]);
    expect(state.historyBytes).toBe(0);
  });

  test('bounds memory on a huge stream and trims leading history blocks', () => {
    let reads       = 0;
    let totalPulled = 0;

    const huge = new InputStreamState({
      read: (buf) => {
        reads++;
        buf.fill(0x61);
        totalPulled += buf.length;

        return buf.length;
      }
    });
    const state = new RewindableState(huge, 'huge');
    const m     = state.mark(4096);

    expect(() => state.readAll('huge'))
      .toThrow("Cannot read past a mark's limit of 4096 bytes.");
    expect(reads).toBe(1);
    expect(totalPulled).toBe(65536);
    expect(state.historyBytes).toBe(4097);
    state.release(m);
    // All 4,097 buffered bytes remain unread because `readAll` did not advance.
    expect(state.historyBytes).toBe(4097);
    expect(state.readBytes(4097, 'huge')?.value.length).toBe(4097);
    expect(state.historyBytes).toBe(0);

    // Unmarked replay tail exceeding 64 KiB stays contiguous on re-mark.
    const big = new Uint8Array(90000);

    for (let i = 0; i < big.length; i++) {
      big[i] = i & 0xff;
    }

    const bigState = new RewindableState(
      new InputStreamState(sourceOver(big, 65536).source), 'big');
    const m1 = bigState.mark();

    expect(bigState.readBytes(70000, 'big')?.value.length).toBe(70000);
    bigState.rewind(m1);
    bigState.release(m1);

    expect(bigState.readByte('big')).toBe(0);

    const m2     = bigState.mark(100);
    const first  = /** @type {FabricBlob} */ (bigState.readBytes(100, 'big'));
    const bytes1 = [...first.value];

    expect(bytes1[0]).toBe(1);
    expect(bytes1[99]).toBe(100);
    expect(() => bigState.readByte('big'))
      .toThrow("Cannot read past a mark's limit of 100 bytes.");

    bigState.rewind(m2);

    const second = /** @type {FabricBlob} */ (bigState.readBytes(100, 'big'));

    expect([...second.value]).toStrictEqual(bytes1);
    bigState.release(m2);

    const rest = bigState.readAll('big').value;

    expect(rest.length).toBe(90000 - 101);
    expect(rest[0]).toBe(101);
    expect(rest[rest.length - 1]).toBe(89999 & 0xff);
    expect(bigState.historyBytes).toBe(0);
  });

  test('releases leading blocks when an older mark is released mid-stream', () => {
    const data = new Uint8Array(150000);

    for (let i = 0; i < data.length; i++) {
      data[i] = i & 0xff;
    }

    const state = new RewindableState(
      new InputStreamState(sourceOver(data, 65536).source), 'big');
    const m1 = state.mark();

    expect(state.readBytes(130000, 'big')?.value.length).toBe(130000);

    const m2 = state.mark(500);

    state.release(m1);
    expect(state.historyBytes).toBeLessThanOrEqual(65536);

    const chunk = /** @type {FabricBlob} */ (state.readBytes(500, 'big'));

    expect(chunk.value[0]).toBe(130000 & 0xff);
    expect(state.historyBytes).toBeLessThanOrEqual(65536 + 500);

    state.rewind(m2);

    const replayed = /** @type {FabricBlob} */ (state.readBytes(500, 'big'));

    expect([...replayed.value]).toStrictEqual([...chunk.value]);
    state.release(m2);
    expect(state.readAll('big').value.length).toBe(150000 - 130500);
    expect(state.historyBytes).toBe(0);
    expect(state.historyBlockCount).toBe(0);
  });

  test('packs small pieces into fixed 64 KiB blocks regardless of chunk size', () => {
    const total = 150000;
    const data  = new Uint8Array(total);

    for (let i = 0; i < total; i++) {
      data[i] = (i * 31 + 7) & 0xff;
    }

    for (const pieceSize of [1, 7, 50, 65536]) {
      const state = new RewindableState(
        new InputStreamState(sourceOver(data, pieceSize).source), 'small');
      const m     = state.mark();
      const first = state.readAll('small').value;

      expect(first.length).toBe(total);
      expect(state.historyBytes).toBe(total);
      expect(state.historyBlockCount).toBe(Math.ceil(total / 65536));

      state.rewind(m);

      const second = state.readAll('small').value;

      expect([...second]).toStrictEqual([...data]);

      state.release(m);
      expect(state.historyBytes).toBe(0);
      expect(state.historyBlockCount).toBe(0);
    }
  });

  test('preserves exact bytes across 64 KiB block edges through mark, rewind, release, and peek', () => {
    const total = (65536 * 3) + 123;
    const data  = new Uint8Array(total);

    for (let i = 0; i < total; i++) {
      data[i] = ((i * 17) ^ (i >>> 8)) & 0xff;
    }

    for (const limit of [65535, 65536]) {
      const state = new RewindableState(
        new InputStreamState(sourceOver(data, 50).source), 'edge');
      const m   = state.mark(limit);
      const got = /** @type {FabricBlob} */ (state.readBytes(limit, 'edge'));

      expect(got.value.length).toBe(limit);
      expect(() => state.readByte('edge'))
        .toThrow(`Cannot read past a mark's limit of ${limit} bytes.`);

      expect(state.historyBytes).toBe(limit + 1);
      expect(state.historyBlockCount).toBe(Math.ceil((limit + 1) / 65536));

      state.rewind(m);

      const replayed = /** @type {FabricBlob} */ (
        state.readBytes(limit, 'edge'));

      expect([...replayed.value])
        .toStrictEqual([...data.subarray(0, limit)]);

      state.release(m);

      const rest = state.readAll('edge').value;

      expect(rest.length).toBe(total - limit);
      expect([...rest]).toStrictEqual([...data.subarray(limit)]);
      expect(state.historyBytes).toBe(0);
      expect(state.historyBlockCount).toBe(0);
    }

    for (const readBeforeRemark of [10, 65536, 70000]) {
      const state = new RewindableState(
        new InputStreamState(sourceOver(data, 65536).source), 'prepend');
      const m1 = state.mark();

      expect(state.readBytes(170000, 'prepend')?.value.length).toBe(170000);
      state.rewind(m1);
      state.release(m1);

      const head = /** @type {FabricBlob} */ (
        state.readBytes(readBeforeRemark, 'prepend'));

      expect([...head.value]).toStrictEqual(
        [...data.subarray(0, readBeforeRemark)]);

      const m2   = state.mark();
      const mid1 = /** @type {FabricBlob} */ (
        state.readBytes(80000, 'prepend'));

      expect([...mid1.value]).toStrictEqual(
        [...data.subarray(readBeforeRemark, readBeforeRemark + 80000)]);

      state.rewind(m2);

      const rest = state.readAll('prepend').value;

      expect(rest.length).toBe(total - readBeforeRemark);
      expect([...rest]).toStrictEqual([...data.subarray(readBeforeRemark)]);

      state.release(m2);
      expect(state.historyBytes).toBe(0);
      expect(state.historyBlockCount).toBe(0);
    }
  });
});
