import { Fval1Parser } from '@this/codec-fval1';
import { Fvj1Parser } from '@this/codec-fvj1';
import { JsonParser, JsoncParser } from '@this/codec-json';
import { FabricBlob, FabricFloat, FabricInt, FabricString } from '@this/data-model';
import { FlanArgError, FlanRuntimeError, FlanSyntaxError } from '@this/error';
import { FlanParser } from '@this/flan-parse';
import { Utf8 } from '@this/util';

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
 * Extracts a numeric JS value from a `FabricInt` or `FabricFloat`.
 *
 * @param {*} value The Fabric value.
 * @returns {number} Its numeric value.
 */
const numOf = (value) => {
  if (value instanceof FabricInt) {
    return Number(value.value);
  }

  expect(value).toBeInstanceOf(FabricFloat);

  return /** @type {FabricFloat} */ (value).value;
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
    // Interactive/terminal-like source that delivers 2 bytes per read.
    const { source, delivered } = sourceOver(Utf8.encode('abcdef'), 2);
    const state = new InputStreamState(source);
    const buf   = new Uint8Array(64);

    // First readSome pulls one 2-byte chunk (does not loop to fill 64 bytes).
    expect(state.readSome(buf, 'tty')).toBe(2);
    expect(Utf8.decode(buf.subarray(0, 2))).toBe('ab');
    expect(delivered).toStrictEqual([2]);

    // Zero-length buffer returns 0 without reading from the source.
    expect(state.readSome(new Uint8Array(0), 'tty')).toBe(0);
    expect(delivered).toStrictEqual([2]);

    // Drain remaining chunks and reach EOF.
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

  test('`snapshot()` and `initial` preserve position, tally, and string-split flags', () => {
    const wrapped = new InputStreamState(
      sourceOver([0x31, 0x0d, 0x0a, 0x32, 0x0a, 0xff]).source);

    expect(wrapped.readSplit(true, false, 'in')).toBe('1');
    expect(wrapped.readByte('in')).toBe(0x32); // '2'

    const snap = wrapped.snapshot(true);

    expect(snap.position).toBe(4);
    expect(snap.tally.origin).toStrictEqual({
      line: 2, column: 2, afterCR: false
    });
    expect(snap.buffered).not.toBeNull();
    const buffered = /** @type {Uint8Array} */ (snap.buffered);

    expect([...buffered]).toStrictEqual([0x0a, 0xff]);

    // Seed a fresh state from `snap` over the remaining bytes.
    const seeded = new InputStreamState(sourceOver(buffered).source, snap);

    expect(() => seeded.readNext(Fval1Parser, 'in'))
      .toThrow('in:3:1: Invalid UTF-8 byte sequence at byte 5.');
  });

  test('`snapshot(false)` omits buffered copy and `initial` copies tally independently', () => {
    const wrapped = new InputStreamState(
      sourceOver(Utf8.encode('ab\ncd')).source);

    expect(wrapped.readBytes(3, 'in')).not.toBeNull();

    const snap = wrapped.snapshot();

    expect(snap.buffered).toBeNull();
    expect(snap.position).toBe(3);

    const first  = new InputStreamState(sourceOver(Utf8.encode('x\n')).source, snap);
    const second = new InputStreamState(sourceOver(Utf8.encode('y')).source, snap);

    expect(first.readSplit(true, false, 'in')).toBe('x');
    // Reading `first` must not mutate `snap.tally` used by `second`.
    expect(second.snapshot().tally.origin).toStrictEqual({
      line: 2, column: 1, afterCR: false
    });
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

    expect(blobText(state.inner.readAll('in'))).toBe('hello world');
    expect(state.historyBytes).toBe(0);
  });

  test('never blocks past one underlying read on a terminal-like source', () => {
    const { source, delivered } = sourceOver(Utf8.encode('hi\nthere\n'), 3);
    const wrapped = new InputStreamState({ ...source, isTerminal: true });
    const state   = new RewindableState(wrapped, 'tty');

    expect(state.isTerminal).toBe(true);
    expect(state.inner.isTerminal).toBe(true);
    expect(state.source).toBe(wrapped.source);

    const m = state.mark();

    expect(state.inner.readSplit(true, false, 'tty')).toBe('hi');
    // Only the first 3-byte chunk ('hi\n') was pulled from the terminal.
    expect(delivered).toStrictEqual([3]);

    state.rewind(m);
    expect(state.inner.readSplit(true, false, 'tty')).toBe('hi');
    expect(delivered).toStrictEqual([3]);

    state.release(m);
    expect(state.inner.readSplit(true, false, 'tty')).toBe('there');
    expect(state.historyBytes).toBe(0);
  });

  test('counts locations from its own start when wrapping a partly-read stream', () => {
    const wrapped = new InputStreamState(
      sourceOver([0x31, 0x0a, 0xff]).source);

    expect(wrapped.readSplit(true, false, 'stdin')).toBe('1');

    const state = new RewindableState(wrapped, 'stdin');

    expect(state.location).toStrictEqual({ byte: 0, line: 1, column: 1 });

    const m = state.mark(2);

    expect(() => state.inner.readNext(Fval1Parser, 'stdin'))
      .toThrow('stdin:1:1: Invalid UTF-8 byte sequence at byte 0.');
    state.rewind(m);
    expect(() => state.inner.readNext(JsonParser, 'stdin'))
      .toThrow('stdin:1:1: Invalid UTF-8 byte sequence at byte 0.');
    state.rewind(m);
    expect([...state.inner.readAll('stdin').value]).toStrictEqual([0xff]);
    expect(state.location).toStrictEqual({ byte: 1, line: 1, column: 2 });
    state.release(m);
  });

  test('tracks `location` across UTF-8, split CRLF, rewinds, and closing', () => {
    // 'aé\r\nb\rc': 'é' is 2 bytes (1 column); split '\r\n' is 1 line break.
    const state = rewindableOver('a\u00e9\r\nb\rc');

    expect(state.location).toStrictEqual({ byte: 0, line: 1, column: 1 });
    expect(state.inner.readByte('in')).toBe(0x61);
    expect(state.location).toStrictEqual({ byte: 1, line: 1, column: 2 });

    // Multi-byte UTF-8 character 'é' (2 bytes, 1 column).
    expect(blobText(state.inner.readBytes(2, 'in'))).toBe('\u00e9');
    expect(state.location).toStrictEqual({ byte: 3, line: 1, column: 3 });

    // Split '\r\n' across two separate reads counts as one line break.
    expect(state.inner.readByte('in')).toBe(0x0d);
    expect(state.location).toStrictEqual({ byte: 4, line: 2, column: 1 });

    const afterCR = state.mark();

    expect(state.inner.readByte('in')).toBe(0x0a);
    expect(state.location).toStrictEqual({ byte: 5, line: 2, column: 1 });
    expect(state.inner.readByte('in')).toBe(0x62);
    expect(state.location).toStrictEqual({ byte: 6, line: 2, column: 2 });

    // Rewinding right after '\r' restores `#afterCR`, keeping line 2 on '\n'.
    state.rewind(afterCR);
    expect(state.location).toStrictEqual({ byte: 4, line: 2, column: 1 });
    expect(state.inner.readByte('in')).toBe(0x0a);
    expect(state.location).toStrictEqual({ byte: 5, line: 2, column: 1 });
    state.release(afterCR);

    // Location stays readable and settled after close.
    state.close();
    expect(state.location).toStrictEqual({ byte: 5, line: 2, column: 1 });
  });

  test('preserves `afterReturn` across rewind on split CRLF', () => {
    // Deliver 2 bytes at a time so 'a\r' arrives before '\nb'.
    const state = rewindableOver('a\r\nb\r\nc', 2, 'in');

    expect(state.inner.readSplit(true, false, 'in')).toBe('a');

    const m = state.mark();

    expect(state.inner.readSplit(true, false, 'in')).toBe('b');
    state.rewind(m);
    expect(state.inner.readSplit(true, false, 'in')).toBe('b');
    state.release(m);
    expect(state.inner.readSplit(true, false, 'in')).toBe('c');
  });

  test('mark stays live across repeated rewinds and invalidates later marks', () => {
    const state = rewindableOver('abcdef');
    const m1    = state.mark();

    expect(m1.position).toBe(0);
    expect(m1.isLive).toBe(true);
    expect(blobText(state.inner.readBytes(2, 'in'))).toBe('ab');

    const m2 = state.mark();

    expect(m2.position).toBe(2);
    expect(m2.isLive).toBe(true);
    expect(blobText(state.inner.readBytes(2, 'in'))).toBe('cd');

    // Rewinding to m1 keeps m1 live and invalidates m2 (position > m1).
    state.rewind(m1);
    expect(m1.isLive).toBe(true);
    expect(m2.isLive).toBe(false);
    expect(() => state.rewind(m2))
      .toThrow(new FlanRuntimeError('Cannot rewind to a released mark.'));

    // Rewind a second time to m1, then release (idempotent).
    expect(blobText(state.inner.readBytes(3, 'in'))).toBe('abc');
    state.rewind(m1);
    expect(blobText(state.inner.readBytes(4, 'in'))).toBe('abcd');
    state.release(m1);
    state.release(m1);
    expect(m1.isLive).toBe(false);
    expect(() => state.rewind(m1))
      .toThrow(new FlanRuntimeError('Cannot rewind to a released mark.'));
    expect(state.historyBytes).toBe(0);
    expect(blobText(state.inner.readAll('in'))).toBe('ef');
  });

  test('two marks at the same position survive rewinding to the first', () => {
    const state = rewindableOver('abcd');
    const m1    = state.mark();
    const m2    = state.mark();

    expect(blobText(state.inner.readBytes(2, 'in'))).toBe('ab');
    state.rewind(m1);
    expect(m1.isLive).toBe(true);
    expect(m2.isLive).toBe(true);
    expect(blobText(state.inner.readBytes(3, 'in'))).toBe('abc');
    state.rewind(m2);
    expect(blobText(state.inner.readAll('in'))).toBe('abcd');
    state.release(m1);
    state.release(m2);
    expect(state.historyBytes).toBe(0);
  });

  test('rewinding after EOF replays history and hits EOF cleanly', () => {
    const state = rewindableOver('xyz');
    const m     = state.mark();

    expect(blobText(state.inner.readAll('in'))).toBe('xyz');
    expect(state.inner.readByte('in')).toBeNull();
    state.rewind(m);
    expect(blobText(state.inner.readAll('in'))).toBe('xyz');
    expect(state.inner.readByte('in')).toBeNull();
    state.release(m);
  });

  test('closing wrapper closes wrapped stream and invalidates live marks', () => {
    const { source, getClosed } = sourceOver(Utf8.encode('abcdef'));
    const wrapped = new InputStreamState(source);
    const state   = new RewindableState(wrapped, 'in');
    const m       = state.mark();

    expect(blobText(state.inner.readBytes(3, 'in'))).toBe('abc');
    expect(state.historyBytes).toBeGreaterThan(0);

    state.close();
    expect(state.closed).toBe(true);
    expect(wrapped.closed).toBe(true);
    expect(getClosed()).toBe(true);
    expect(m.isLive).toBe(false);
    expect(state.historyBytes).toBe(0);

    const closedErr = new FlanRuntimeError(
      'Cannot read from `in`: it is closed.');

    expect(() => state.mark(10, 'in')).toThrow(closedErr);
    expect(() => state.rewind(m, 'in')).toThrow(closedErr);
    expect(() => state.inner.readByte('in')).toThrow(closedErr);
    // Idempotent release and close on a closed stream do nothing.
    state.release(m);
    state.close();
  });

  test('closing wrapped stream externally closes wrapper and frees history', () => {
    const wrapped = new InputStreamState(
      sourceOver(Utf8.encode('abcdef')).source);
    const state = new RewindableState(wrapped, 'in');
    const m     = state.mark();

    expect(blobText(state.inner.readBytes(3, 'in'))).toBe('abc');
    expect(state.historyBytes).toBeGreaterThan(0);

    wrapped.close();
    expect(state.closed).toBe(true);
    expect(m.isLive).toBe(false);

    expect(() => state.inner.readByte('in')).toThrow(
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
    expect(() => state.mark(Infinity, 'in')).toThrow(
      new FlanRuntimeError('Cannot read from `in`: it is closed.'));
  });

  test('propagates host I/O errors with stream path', () => {
    const wrapped = new InputStreamState({
      read: () => {
        throw new Error('EIO');
      }
    });
    const state = new RewindableState(wrapped, 'disk.dat');

    expect(() => state.inner.readByte('disk.dat')).toThrow(
      new FlanRuntimeError('Cannot read from `disk.dat`: EIO.'));
  });

  test('byte reads enforce exact `maxBytes` across chunk sizes without losing peeked byte', () => {
    const out = acrossChunkSizes('abcdef', (state) => {
      const m  = state.mark(5);
      const b0 = blobText(state.inner.readBytes(5, 'stdin'));
      const e1 = tryRead(() => state.inner.readByte('stdin'));

      state.rewind(m);

      const e2 = tryRead(() => state.inner.readBytes(6, 'stdin'));
      // Failed byte read leaves position unchanged; 5-byte read still succeeds.
      const b1 = blobText(state.inner.readBytes(5, 'stdin'));

      state.release(m);

      // Releasing preserves the 1 peeked byte ('f').
      const b2 = state.inner.readByte('stdin');
      const b3 = state.inner.readByte('stdin');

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
      const e1 = tryRead(() => state.inner.readByte('stdin'));

      state.release(m);

      const a  = state.inner.readByte('stdin');
      const b  = state.inner.readByte('stdin');
      const m2 = state.mark(0);
      const e2 = state.inner.readByte('stdin');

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

  test.each([
    ['fval1', Fval1Parser, ''],
    ['fvj1', Fvj1Parser, 'fvj1:'],
    ['json', JsonParser, ''],
    ['jsonc', JsoncParser, '']
  ])('value format `%s` is chunk-size invariant across `maxBytes` boundaries', (
      name_unused, Parser, prefix
  ) => {
    const pLen    = prefix.length;
    const twoNums = `${prefix}12345 ${prefix}67890`;

    // 1. Delimiter counts: "12345 67890" fails at pLen+5, succeeds at pLen+6.
    const under = acrossChunkSizes(twoNums, (state) => {
      const m   = state.mark(pLen + 5);
      const err = tryRead(() => state.inner.readNext(Parser, 'stdin'));

      state.rewind(m);
      state.release(m);

      const v = numOf(state.inner.readNext(Parser, 'stdin'));

      return { err, v };
    });

    expect(under.err).toStrictEqual({
      ok:      false,
      kind:    'FlanRuntimeError',
      message: `Cannot read past a mark's limit of ${pLen + 5} bytes.`
    });
    expect(under.v).toBe(12345);

    const exact = acrossChunkSizes(twoNums, (state) => {
      const m   = state.mark(pLen + 6);
      const v1  = numOf(state.inner.readNext(Parser, 'stdin'));
      const sp  = state.inner.readByte('stdin');
      const err = tryRead(() => state.inner.readByte('stdin'));

      state.release(m);

      const v2 = numOf(state.inner.readNext(Parser, 'stdin'));

      return { v1, sp, err, v2 };
    });

    expect(exact).toStrictEqual({
      v1:  12345,
      sp:  0x20,
      err: {
        ok:      false,
        kind:    'FlanRuntimeError',
        message: `Cannot read past a mark's limit of ${pLen + 6} bytes.`
      },
      v2: 67890
    });

    // 2. Exact length at EOF succeeds without needing a delimiter byte.
    const atEof = acrossChunkSizes(`${prefix}12345`, (state) => {
      const m   = state.mark(pLen + 5);
      const v   = numOf(state.inner.readNext(Parser, 'stdin'));
      const end = state.inner.readNext(Parser, 'stdin');

      state.release(m);

      return { v, end };
    });

    expect(atEof).toStrictEqual({ v: 12345, end: null });

    // 3. Self-delimited value "[1]xyz" needs only pLen+3 bytes.
    const bracket = acrossChunkSizes(`${prefix}[1]xyz`, (state) => {
      const m   = state.mark(pLen + 3);
      const v   = state.inner.readNext(Parser, 'stdin');
      const err = tryRead(() => state.inner.readByte('stdin'));

      state.release(m);

      const rest = blobText(state.inner.readAll('stdin'));

      return { ok: v !== null, err, rest };
    });

    expect(bracket).toStrictEqual({
      ok:  true,
      err: {
        ok:      false,
        kind:    'FlanRuntimeError',
        message: `Cannot read past a mark's limit of ${pLen + 3} bytes.`
      },
      rest: 'xyz'
    });

    // 4. Syntax error before limit vs limit before syntax error.
    const synFirst = acrossChunkSizes(`${prefix}[1, ] 99999`, (state) => {
      state.mark(pLen + 5);

      return tryRead(() => state.inner.readNext(Parser, 'stdin'));
    });

    expect(synFirst.ok).toBe(false);
    expect(/** @type {{ kind: string }} */ (synFirst).kind).toBe(
      FlanSyntaxError.NAME);

    const limFirst = acrossChunkSizes(`${prefix}[1, 2, ]`, (state) => {
      state.mark(pLen + 5);

      return tryRead(() => state.inner.readNext(Parser, 'stdin'));
    });

    expect(limFirst).toStrictEqual({
      ok:      false,
      kind:    'FlanRuntimeError',
      message: `Cannot read past a mark's limit of ${pLen + 5} bytes.`
    });

    // 5. Consecutive series reads under one mark.
    const series = acrossChunkSizes(
      `${prefix}1 ${prefix}2 ${prefix}3456`, (state) => {
        const m  = state.mark((pLen + 2) * 2);
        const v1 = numOf(state.inner.readNext(Parser, 'stdin'));
        const v2 = numOf(state.inner.readNext(Parser, 'stdin'));
        const e3 = tryRead(() => state.inner.readNext(Parser, 'stdin'));

        state.rewind(m);
        state.release(m);

        const a = numOf(state.inner.readNext(Parser, 'stdin'));
        const b = numOf(state.inner.readNext(Parser, 'stdin'));
        const c = numOf(state.inner.readNext(Parser, 'stdin'));

        return { v1, v2, e3, a, b, c };
      });

    expect(series).toStrictEqual({
      v1: 1,
      v2: 2,
      e3: {
        ok:      false,
        kind:    'FlanRuntimeError',
        message: `Cannot read past a mark's limit of ${(pLen + 2) * 2} bytes.`
      },
      a: 1,
      b: 2,
      c: 3456
    });

    // 6. Whole-input reads (`toEnd: true`).
    const wholeOk = acrossChunkSizes(`${prefix}12345`, (state) => {
      const m = state.mark(pLen + 5);
      const v = numOf(state.inner.readWhole(Parser, 'stdin'));

      state.release(m);

      return v;
    });

    expect(wholeOk).toBe(12345);

    const wholeFail = acrossChunkSizes(`${prefix}12345 `, (state) => {
      state.mark(pLen + 5);

      return tryRead(() => state.inner.readWhole(Parser, 'stdin'));
    });

    expect(wholeFail).toStrictEqual({
      ok:      false,
      kind:    'FlanRuntimeError',
      message: `Cannot read past a mark's limit of ${pLen + 5} bytes.`
    });
  });

  test('`flanCode` and all `string` split modes are chunk-size invariant', () => {
    // flanCode (`readRestText` + `FlanParser.parseProgram`)
    const codeOk = acrossChunkSizes('1 + 2', (state) => {
      const m    = state.mark(5);
      const text = state.inner.readRestText('stdin');
      const ast  = FlanParser.parseProgram(text, 'stdin');

      state.release(m);

      return ast !== null;
    });

    expect(codeOk).toBe(true);

    const codeFail = acrossChunkSizes('1 + 23', (state) => {
      state.mark(5);

      return tryRead(() => state.inner.readRestText('stdin'));
    });

    expect(codeFail).toStrictEqual({
      ok:      false,
      kind:    'FlanRuntimeError',
      message: "Cannot read past a mark's limit of 5 bytes."
    });

    // string @none
    const sNone = acrossChunkSizes('hello!', (state) => {
      const m   = state.mark(5);
      const err = tryRead(() => state.inner.readRestText('stdin'));

      state.rewind(m);
      state.release(m);

      return { err, text: state.inner.readRestText('stdin') };
    });

    expect(sNone.text).toBe('hello!');
    expect(sNone.err.ok).toBe(false);

    // string @newlineSeparated
    const sNlSep = acrossChunkSizes('abc\ndef', (state) => {
      const m   = state.mark(4);
      const l1  = state.inner.readSplit(true, false, 'stdin');
      const err = tryRead(() => state.inner.readSplit(true, false, 'stdin'));

      state.release(m);

      const l2 = state.inner.readSplit(true, false, 'stdin');

      return { l1, err, l2 };
    });

    expect(sNlSep).toStrictEqual({
      l1:  'abc',
      err: {
        ok:      false,
        kind:    'FlanRuntimeError',
        message: "Cannot read past a mark's limit of 4 bytes."
      },
      l2: 'def'
    });

    // string @newlineTerminated with CRLF
    const sNlTerm3 = acrossChunkSizes('ab\r\ncd', (state) => {
      state.mark(3);

      return tryRead(() => state.inner.readSplit(true, true, 'stdin'));
    });

    expect(sNlTerm3).toStrictEqual({
      ok:      false,
      kind:    'FlanRuntimeError',
      message: "Cannot read past a mark's limit of 3 bytes."
    });

    const sNlTerm4 = acrossChunkSizes('ab\r\ncd', (state) => {
      const m   = state.mark(4);
      const l1  = state.inner.readSplit(true, true, 'stdin');
      const err = tryRead(() => state.inner.readSplit(true, true, 'stdin'));

      state.release(m);

      const l2 = state.inner.readSplit(true, true, 'stdin');

      return { l1, err, l2 };
    });

    expect(sNlTerm4).toStrictEqual({
      l1:  'ab\r\n',
      err: {
        ok:      false,
        kind:    'FlanRuntimeError',
        message: "Cannot read past a mark's limit of 4 bytes."
      },
      l2: 'cd'
    });

    // string @nullSeparated & @nullTerminated
    const sNull = acrossChunkSizes('ab\0cd\0', (state) => {
      const m   = state.mark(3);
      const a   = state.inner.readSplit(false, false, 'stdin');
      const err = tryRead(() => state.inner.readSplit(false, false, 'stdin'));

      state.rewind(m);

      const aTerm = state.inner.readSplit(false, true, 'stdin');

      state.release(m);

      const bTerm = state.inner.readSplit(false, true, 'stdin');

      return { a, err, aTerm, bTerm };
    });

    expect(sNull).toStrictEqual({
      a:   'ab',
      err: {
        ok:      false,
        kind:    'FlanRuntimeError',
        message: "Cannot read past a mark's limit of 3 bytes."
      },
      aTerm: 'ab\0',
      bTerm: 'cd\0'
    });
  });

  test('multi-byte and invalid UTF-8 at mark ceiling are chunk-size invariant', () => {
    const splitChar = acrossChunkSizes('"é"', (state) => {
      const m   = state.mark(2); // 0x22, 0xc3 (first byte of é)
      const err = tryRead(() => state.inner.readNext(JsonParser, 'stdin'));

      state.rewind(m);
      state.release(m);

      const v = state.inner.readNext(JsonParser, 'stdin');

      return { err, text: /** @type {FabricString} */ (v).value };
    });

    expect(splitChar).toStrictEqual({
      err: {
        ok:      false,
        kind:    'FlanRuntimeError',
        message: "Cannot read past a mark's limit of 2 bytes."
      },
      text: 'é'
    });

    const badAtCeiling = acrossChunkSizes(
      new Uint8Array([0x31, 0x20, 0xff, 0x33]), (state) => {
        const v1  = numOf(state.inner.readNext(Fval1Parser, 'stdin'));
        const m   = state.mark(1);
        const err = tryRead(() => state.inner.readNext(Fval1Parser, 'stdin'));

        state.release(m);

        return { v1, err };
      });

    expect(badAtCeiling).toStrictEqual({
      v1:  1,
      err: {
        ok:      false,
        kind:    'FlanRuntimeError',
        message: "Cannot read past a mark's limit of 1 byte."
      }
    });
  });

  test('multiple marks with different limits, pre-buffered resets, and ties are chunk-size invariant', () => {
    // Inner tighter mark after outer mark buffered past inner's ceiling.
    const nested = acrossChunkSizes('[1] 23456 789', (state) => {
      const m1 = state.mark(10); // ceiling 10
      const v1 = state.inner.readNext(Fval1Parser, 'stdin'); // pos 3
      const m2 = state.mark(3); // ceiling 6
      const b1 = blobText(state.inner.readBytes(3, 'stdin')); // ' 23'
      const e1 = tryRead(() => state.inner.readByte('stdin'));

      state.release(m2); // restores m1 (ceiling 10 -> 4 bytes left)

      const b2 = blobText(state.inner.readBytes(4, 'stdin')); // '456 '
      const e2 = tryRead(() => state.inner.readByte('stdin'));

      state.rewind(m1);

      const v1Again = state.inner.readNext(Fval1Parser, 'stdin');

      state.release(m1);

      return { ok1: v1 !== null, b1, e1, b2, e2, ok2: v1Again !== null };
    });

    expect(nested).toStrictEqual({
      ok1: true,
      b1:  ' 23',
      e1:  {
        ok:      false,
        kind:    'FlanRuntimeError',
        message: "Cannot read past a mark's limit of 3 bytes."
      },
      b2: '456 ',
      e2: {
        ok:      false,
        kind:    'FlanRuntimeError',
        message: "Cannot read past a mark's limit of 10 bytes."
      },
      ok2: true
    });

    // Pre-buffered bytes before the first mark (0 -> 1 transition).
    const prebuf = acrossChunkSizes('1 23456789', (state) => {
      const v1 = numOf(state.inner.readNext(Fval1Parser, 'stdin'));
      const m  = state.mark(3);
      const b  = blobText(state.inner.readBytes(3, 'stdin'));
      const e  = tryRead(() => state.inner.readByte('stdin'));

      state.rewind(m);

      const bAgain = blobText(state.inner.readBytes(3, 'stdin'));

      state.release(m);

      const rest = blobText(state.inner.readAll('stdin'));

      return { v1, b, e, bAgain, rest };
    });

    expect(prebuf).toStrictEqual({
      v1: 1,
      b:  ' 23',
      e:  {
        ok:      false,
        kind:    'FlanRuntimeError',
        message: "Cannot read past a mark's limit of 3 bytes."
      },
      bAgain: ' 23',
      rest:   '456789'
    });

    // Ceiling tie reports the smaller `maxBytes`.
    const tie = acrossChunkSizes('abcdefgh', (state) => {
      const m1 = state.mark(6); // pos 0, ceiling 6
      state.inner.readBytes(2, 'stdin');

      const m2 = state.mark(4); // pos 2, ceiling 6
      state.inner.readBytes(4, 'stdin');

      const err = tryRead(() => state.inner.readByte('stdin'));

      state.release(m2);
      state.release(m1);

      return err;
    });

    expect(tie).toStrictEqual({
      ok:      false,
      kind:    'FlanRuntimeError',
      message: "Cannot read past a mark's limit of 4 bytes."
    });

    // Inner unlimited mark cannot escape outer limit.
    const innerUnlim = acrossChunkSizes('abcdef', (state) => {
      const m1  = state.mark(4);
      const b   = blobText(state.inner.readBytes(2, 'stdin'));
      const m2  = state.mark();
      const err = tryRead(() => state.inner.readBytes(3, 'stdin'));

      state.release(m1); // lifts outer limit; m2 is unbounded

      const rest = blobText(state.inner.readAll('stdin'));

      state.release(m2);

      return { b, err, rest };
    });

    expect(innerUnlim).toStrictEqual({
      b:   'ab',
      err: {
        ok:      false,
        kind:    'FlanRuntimeError',
        message: "Cannot read past a mark's limit of 4 bytes."
      },
      rest: 'cdef'
    });
  });

  test('bounds memory on a huge stream and trims oversized leading history chunks', () => {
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

    expect(() => state.inner.readAll('huge'))
      .toThrow("Cannot read past a mark's limit of 4096 bytes.");
    expect(reads).toBe(1);
    expect(totalPulled).toBe(65536);
    expect(state.historyBytes).toBe(4097);
    state.release(m);
    expect(state.historyBytes).toBe(1);

    // Unmarked replay tail exceeding 64 KiB stays contiguous on re-mark.
    const big = new Uint8Array(90000);

    for (let i = 0; i < big.length; i++) {
      big[i] = i & 0xff;
    }

    const bigState = new RewindableState(
      new InputStreamState(sourceOver(big, 65536).source), 'big');
    const m1 = bigState.mark();

    expect(bigState.inner.readBytes(70000, 'big')?.value.length).toBe(70000);
    bigState.rewind(m1);
    bigState.release(m1);

    // Pull 65,536 bytes from the 70,000-byte replay tail, read 1, then mark.
    expect(bigState.inner.readByte('big')).toBe(0);

    const m2     = bigState.mark(100);
    const first  = /** @type {FabricBlob} */ (bigState.inner.readBytes(100, 'big'));
    const bytes1 = [...first.value];

    expect(bytes1[0]).toBe(1);
    expect(bytes1[99]).toBe(100);
    expect(() => bigState.inner.readByte('big'))
      .toThrow("Cannot read past a mark's limit of 100 bytes.");

    bigState.rewind(m2);

    const second = /** @type {FabricBlob} */ (bigState.inner.readBytes(100, 'big'));

    expect([...second.value]).toStrictEqual(bytes1);
    bigState.release(m2);

    const rest = bigState.inner.readAll('big').value;

    expect(rest.length).toBe(90000 - 101);
    expect(rest[0]).toBe(101);
    expect(rest[rest.length - 1]).toBe(89999 & 0xff);
    expect(bigState.historyBytes).toBe(0);
  });

  test('releases leading chunks when an older mark is released mid-stream', () => {
    const data = new Uint8Array(150000);

    for (let i = 0; i < data.length; i++) {
      data[i] = i & 0xff;
    }

    const state = new RewindableState(
      new InputStreamState(sourceOver(data, 65536).source), 'big');
    const m1 = state.mark();

    expect(state.inner.readBytes(130000, 'big')?.value.length).toBe(130000);

    const m2 = state.mark(500);

    state.release(m1);

    // At most one partial leading chunk (< 64 KiB) remains before m2.
    expect(state.historyBytes).toBeLessThanOrEqual(65536);

    const chunk = /** @type {FabricBlob} */ (state.inner.readBytes(500, 'big'));

    expect(chunk.value[0]).toBe(130000 & 0xff);
    expect(state.historyBytes).toBeLessThanOrEqual(65536 + 500);

    state.rewind(m2);

    const replayed = /** @type {FabricBlob} */ (state.inner.readBytes(500, 'big'));

    expect([...replayed.value]).toStrictEqual([...chunk.value]);
    state.release(m2);
    // Unconsumed replay tail drains to zero once read past.
    expect(state.inner.readAll('big').value.length).toBe(150000 - 130500);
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
      const m = state.mark();
      const first = state.inner.readAll('small').value;

      expect(first.length).toBe(total);
      expect(state.historyBytes).toBe(total);
      expect(state.historyBlockCount).toBe(Math.ceil(total / 65536));

      state.rewind(m);

      const second = state.inner.readAll('small').value;

      expect([...second]).toStrictEqual([...data]);

      state.release(m);
      expect(state.historyBytes).toBe(0);
      expect(state.historyBlockCount).toBe(0);
    }
  });

  test('preserves exact bytes across 64 KiB block edges through mark, rewind, release, and peek', () => {
    // 3 full blocks + tail, with distinctive bytes at every block boundary.
    const total = (65536 * 3) + 123;
    const data  = new Uint8Array(total);

    for (let i = 0; i < total; i++) {
      data[i] = ((i * 17) ^ (i >>> 8)) & 0xff;
    }

    // 1. Peek byte landing right on a 64 KiB edge (maxBytes = 65535 and 65536).
    for (const limit of [65535, 65536]) {
      const state = new RewindableState(
        new InputStreamState(sourceOver(data, 50).source), 'edge');
      const m = state.mark(limit);
      const got = /** @type {FabricBlob} */ (state.inner.readBytes(limit, 'edge'));

      expect(got.value.length).toBe(limit);
      expect(() => state.inner.readByte('edge'))
        .toThrow(`Cannot read past a mark's limit of ${limit} bytes.`);

      // Block count reflects `limit + 1` bytes packed into 64 KiB blocks.
      expect(state.historyBytes).toBe(limit + 1);
      expect(state.historyBlockCount).toBe(
        Math.ceil((limit + 1) / 65536));

      state.rewind(m);

      const replayed = /** @type {FabricBlob} */ (
        state.inner.readBytes(limit, 'edge'));

      expect([...replayed.value])
        .toStrictEqual([...data.subarray(0, limit)]);

      state.release(m);

      // Peeked byte at `limit` and all remaining bytes stay intact.
      const rest = state.inner.readAll('edge').value;

      expect(rest.length).toBe(total - limit);
      expect([...rest]).toStrictEqual([...data.subarray(limit)]);
      expect(state.historyBytes).toBe(0);
      expect(state.historyBlockCount).toBe(0);
    }

    // 2. Prepending buffered bytes onto an unmarked replay tail both within
    //    `baseOffset` and spanning multiple new leading blocks.
    for (const readBeforeRemark of [10, 65536, 70000]) {
      const state = new RewindableState(
        new InputStreamState(sourceOver(data, 65536).source), 'prepend');
      const m1 = state.mark();

      // Record > 2.5 blocks, then rewind and release to leave an unmarked tail.
      expect(state.inner.readBytes(170000, 'prepend')?.value.length)
        .toBe(170000);
      state.rewind(m1);
      state.release(m1);

      // Read `readBeforeRemark` bytes (advancing `#inner` and leaving both
      // `#inner.#buffer` bytes and an unmarked `#history` tail), then re-mark.
      const head = /** @type {FabricBlob} */ (
        state.inner.readBytes(readBeforeRemark, 'prepend'));

      expect([...head.value]).toStrictEqual(
        [...data.subarray(0, readBeforeRemark)]);

      const m2    = state.mark();
      const mid1  = /** @type {FabricBlob} */ (
        state.inner.readBytes(80000, 'prepend'));

      expect([...mid1.value]).toStrictEqual(
        [...data.subarray(readBeforeRemark, readBeforeRemark + 80000)]);

      state.rewind(m2);

      const rest = state.inner.readAll('prepend').value;

      expect(rest.length).toBe(total - readBeforeRemark);
      expect([...rest]).toStrictEqual([...data.subarray(readBeforeRemark)]);

      state.release(m2);
      expect(state.historyBytes).toBe(0);
      expect(state.historyBlockCount).toBe(0);
    }
  });
});
