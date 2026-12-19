import {
  FabricBlob, FabricBoolean, FabricInt, FabricRecord, FabricString, IotaFactory
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import {
  FabricForwarder, FabricInputStream, FabricRewindableInputStream,
  FabricStreamMark
} from '@this/std-core';
import { Utf8 } from '@this/util';

import { SeparatedStringReader } from '#p/SeparatedStringReader';

/**
 * Makes a byte source over `input` with fixed or per-read chunk limits.
 *
 * @param {string|Uint8Array|Array<number>} input The input bytes or text.
 * @param {number|Array<number>} [chunking] Chunk size or per-read caps.
 * @param {?() => void} [onRead] Optional hook called before each read.
 * @returns {{ source: import('@this/std-core').ByteSource,
 *   reads: () => number }} Source and read counter.
 */
const makeSource = (input, chunking = 65536, onRead = null) => {
  const bytes = (typeof input === 'string')
    ? Utf8.encode(input)
    : Uint8Array.from(input);
  let at    = 0;
  let reads = 0;

  return {
    reads:  () => reads,
    source: {
      read: (buffer) => {
        if (onRead !== null) {
          onRead();
        }

        const cap = Array.isArray(chunking)
          ? (chunking[reads] ?? 65536)
          : chunking;

        reads++;

        const count = Math.min(buffer.length, cap, bytes.length - at);

        buffer.set(bytes.subarray(at, at + count));
        at += count;

        return count;
      }
    }
  };
};

/**
 * Makes a `FabricRewindableInputStream` over `input`.
 *
 * @param {string|Uint8Array|Array<number>} input The input.
 * @param {number|Array<number>} [chunking] Chunking policy.
 * @param {?() => void} [onRead] Optional pre-read hook.
 * @param {string} [name] Stream name.
 * @returns {{ stream: FabricRewindableInputStream, reads: () => number }}
 *   Stream and read counter.
 */
const rewindableStream = (
    input, chunking = 65536, onRead = null, name = 'test'
) => {
  const { source, reads } = makeSource(input, chunking, onRead);
  const iotas             = new IotaFactory();
  const plain             = new FabricInputStream(iotas.makeIota(name), source);

  return {
    stream: new FabricRewindableInputStream(iotas.makeIota(name), iotas, plain),
    reads
  };
};

/**
 * Wraps a stream or mark in a `FabricForwarder` dispatching public methods.
 *
 * @param {*} target The object to forward to.
 * @param {string} [name] Forwarder iota name.
 * @returns {FabricForwarder} The forwarder.
 */
const forwardTo = (target, name = 'test') => new FabricForwarder(
  new IotaFactory().makeIota(name),
  {},
  (methodName, args, keywords) => {
    const fn = target[`_model_${methodName}`];

    if (typeof fn !== 'function') {
      throw FlanRuntimeError.unsupportedMethod(methodName, target.className);
    }

    const result = (keywords.size === 0)
      ? fn.apply(target, args)
      : fn.apply(target, [...args, keywords]);

    if (result instanceof FabricStreamMark) {
      return forwardTo(result, 'mark');
    }

    return result;
  });

/**
 * Builds a `FabricForwarder` backed by a method-handler map.
 *
 * @param {Record<string, (...args: Array<*>) => *>} handlers Handlers.
 * @param {string} [name] Forwarder name.
 * @returns {FabricForwarder} The forwarder.
 */
const customForwarder = (handlers, name = 'custom') => new FabricForwarder(
  new IotaFactory().makeIota(name),
  {},
  (methodName, args, keywords) => {
    const fn = handlers[methodName];

    if (typeof fn !== 'function') {
      throw FlanRuntimeError.unsupportedMethod(methodName, 'FakeStream');
    }

    return fn(args, keywords);
  });

/**
 * Makes a valid location record `{ byte, line, column }`.
 *
 * @param {number} [byte] Byte offset.
 * @param {number} [line] 1-based line.
 * @param {number} [column] 1-based column.
 * @returns {FabricRecord} The record.
 */
const locationRecord = (byte = 0, line = 1, column = 1) => new FabricRecord([
  ['byte', FabricInt.from(byte)],
  ['column', FabricInt.from(column)],
  ['line', FabricInt.from(line)]
]);

/**
 * Drains a `SeparatedStringReader` collecting each string and intermediate
 * `location`, or any error thrown.
 *
 * @param {FabricRewindableInputStream} stream The stream.
 * @param {boolean} newline Whether splits are newlines rather than nulls.
 * @param {boolean} usePublic Whether to force `readPublic()`.
 * @returns {{ values: Array<{ value: string, loc: * }>, error: ?{ kind: string,
 *   message: string } }} Collected trace.
 */
const drain = (stream, newline, usePublic) => {
  const reader = new SeparatedStringReader(stream, newline);
  const values = [];

  try {
    for (;;) {
      const value = usePublic ? reader.readPublic() : reader.read();

      if (value === null) {
        // Calling again after the end keeps returning `null`.
        expect(usePublic ? reader.readPublic() : reader.read()).toBeNull();
        break;
      }

      values.push({ value, loc: stream.rewindState.location });
    }

    return { values, error: null };
  } catch (e) {
    const err = /** @type {Error} */ (e);

    return {
      values,
      error: { kind: err.constructor.name, message: err.message }
    };
  }
};

describe('SeparatedStringReader', () => {
  describe('separated semantics: owed strings, trailing separators, and endings', () => {
    test.each([
      { label: 'empty input', input: '', newline: true, expected: [''] },
      { label: 'single newline', input: '\n', newline: true, expected: ['', ''] },
      { label: 'two lines trailing LF', input: 'a\nb\n', newline: true, expected: ['a', 'b', ''] },
      { label: 'two lines no trailing LF', input: 'a\nb', newline: true, expected: ['a', 'b'] },
      { label: 'CRLF trailing', input: 'a\r\nb\r\n', newline: true, expected: ['a', 'b', ''] },
      { label: 'two bare CRs', input: '\r\r', newline: true, expected: ['', '', ''] },
      { label: 'mixed endings', input: 'a\nb\r\nc\rd\r', newline: true, expected: ['a', 'b', 'c', 'd', ''] },
      { label: 'BOM preserved', input: '\ufeffhello\n', newline: true, expected: ['\ufeffhello', ''] },
      { label: 'empty null-separated', input: '', newline: false, expected: [''] },
      { label: 'single null', input: '\0', newline: false, expected: ['', ''] },
      { label: 'null trailing', input: 'a\0b\nc\0', newline: false, expected: ['a', 'b\nc', ''] },
      { label: 'null no trailing', input: 'a\0b', newline: false, expected: ['a', 'b'] }
    ])('$label (fast, public, and forwarder)', ({ input, newline, expected }) => {
      for (const mode of ['fast', 'public', 'forwarder']) {
        const { stream } = rewindableStream(input, 65536);
        const target     = (mode === 'forwarder') ? forwardTo(stream) : stream;
        const reader     = new SeparatedStringReader(target, newline);
        const got        = [];

        for (;;) {
          const s = (mode === 'public') ? reader.readPublic() : reader.read();

          if (s === null) {
            break;
          }

          got.push(s);
        }

        expect(got).toStrictEqual(expected);
        expect((mode === 'public') ? reader.readPublic() : reader.read())
          .toBeNull();
      }
    });
  });

  describe('slow pipe: returns immediately at `\\r` without waiting for the next byte', () => {
    /**
     * Makes a gated stream whose source throws if read when no chunk is queued.
     *
     * @returns {{ stream: FabricRewindableInputStream,
     *   push: (s: string) => void, end: () => void, reads: () => number }}
     *   Controller.
     */
    const gatedStream = () => {
      /** @type {Array<?Uint8Array>} */
      const queue = [];
      let   reads = 0;
      const iotas = new IotaFactory();
      const plain = new FabricInputStream(iotas.makeIota('pipe'), {
        read: (buffer) => {
          if (queue.length === 0) {
            throw new Error('reader pulled past separator');
          }

          reads++;

          const next = queue.shift() ?? null;

          if (next === null) {
            return 0;
          }

          const count = Math.min(buffer.length, next.length);

          buffer.set(next.subarray(0, count));

          if (count < next.length) {
            queue.unshift(next.subarray(count));
          }

          return count;
        }
      });

      return {
        stream: new FabricRewindableInputStream(
          iotas.makeIota('pipe'), iotas, plain),
        push:   (s) => queue.push(Utf8.encode(s)),
        end:    () => queue.push(null),
        reads:  () => reads
      };
    };

    test.each([
      { label: 'fast path', usePublic: false, wrapFwd: false },
      { label: 'public path', usePublic: true, wrapFwd: false },
      { label: 'through Forwarder', usePublic: false, wrapFwd: true }
    ])('matches streaming `a\\nb` | `c\\r` | `\\nd\\n` without waiting after `\\r` ($label)', ({ usePublic, wrapFwd }) => {
      const g      = gatedStream();
      const target = wrapFwd ? forwardTo(g.stream, 'pipe') : g.stream;
      const reader = new SeparatedStringReader(target, true);
      const next   = () => usePublic ? reader.readPublic() : reader.read();

      g.push('a\nb');
      expect(next()).toBe('a');
      expect(g.reads()).toBe(1);

      // `c\r` ends at `\r`: returns `"bc"` immediately without pulling chunk 3!
      g.push('c\r');
      expect(next()).toBe('bc');
      expect(g.reads()).toBe(2);

      // Next chunk starts with `\n`: skipped as part of `\r\n`, returns `"d"`.
      g.push('\nd\n');
      expect(next()).toBe('d');
      expect(g.reads()).toBe(3);

      // EOF returns the owed `""`, then `null` without reading again.
      g.end();
      expect(next()).toBe('');
      expect(g.reads()).toBe(4);
      expect(next()).toBeNull();
      expect(g.reads()).toBe(4);
    });
  });

  describe('UTF-8 split across chunks and error locations', () => {
    test('multi-byte UTF-8 split at every byte boundary decodes cleanly', () => {
      for (const ch of ['é', '€', '😀']) {
        const text  = `a${ch}b\r\n${ch}\n`;
        const bytes = Utf8.encode(text);

        for (const usePublic of [false, true]) {
          const { stream } = rewindableStream(bytes, 1);
          const res        = drain(stream, true, usePublic);

          expect(res.error).toBeNull();
          expect(res.values.map((v) => v.value))
            .toStrictEqual([`a${ch}b`, ch, '']);
        }
      }
    });

    test('invalid UTF-8 right after skipped `\\n` of `\\r\\n` reports exact byte, line, and column', () => {
      // "a\r\n" (bytes 0,1,2) followed by 0xff at byte 3 (line 2, col 1), "\n"
      const bytes = Uint8Array.from([0x61, 0x0d, 0x0a, 0xff, 0x0a]);

      for (const chunkSize of [1, 2, 65536]) {
        for (const usePublic of [false, true]) {
          const { stream } = rewindableStream(bytes, chunkSize);
          const reader     = new SeparatedStringReader(stream, true);
          const next       = () =>
            usePublic ? reader.readPublic() : reader.read();

          expect(next()).toBe('a');
          expect(() => next()).toThrow(
            'test:2:1: Invalid UTF-8 byte sequence at byte 3.');
        }
      }
    });
  });

  describe('peak memory, mixing reads, marks, and limits', () => {
    test('multi-MiB line stays within 2 blocks on both fast and public paths', () => {
      const big = Utf8.encode(`${'x'.repeat(1_000_000)}\ntail`);

      for (const usePublic of [false, true]) {
        let peakBlocks = 0;

        /** @type {?FabricRewindableInputStream} */
        let stream    = null;
        const created = rewindableStream(big, 65536, () => {
          if (stream !== null) {
            peakBlocks = Math.max(
              peakBlocks, stream._testing_historyBlockCount());
          }
        });

        stream = created.stream;

        const reader = new SeparatedStringReader(stream, true);
        const next   = () => usePublic ? reader.readPublic() : reader.read();

        expect(next()?.length).toBe(1_000_000);
        expect(peakBlocks).toBeLessThanOrEqual(2);
        expect(next()).toBe('tail');
        expect(next()).toBeNull();
        expect(stream._testing_historyBlockCount()).toBe(0);
      }
    });

    test('mixing reads: stops right at separator, allows byte reads and rewinds between calls', () => {
      for (const usePublic of [false, true]) {
        const { stream } = rewindableStream('one\ntwo\nthree', 3);
        const reader     = new SeparatedStringReader(stream, true);
        const next       = () =>
          usePublic ? reader.readPublic() : reader.read();

        expect(next()).toBe('one');

        // Interleave a byte read (`'t'`), then continue reading lines.
        expect(stream._model_readByte()).toStrictEqual(FabricInt.from(0x74));
        expect(next()).toBe('wo');

        // Rewind while active (`#owed` is still true).
        const m = stream._model_mark();

        expect(next()).toBe('three');
        // Once done (`#owed` is false), rewinding does not revive the reader.
        m._model_rewind();
        m._model_release();
        expect(next()).toBeNull();
      }
    });

    test('respects caller `maxBytes` and keeps caller mark live on failure', () => {
      for (const usePublic of [false, true]) {
        const { stream } = rewindableStream('abc\r\ndef', 64);
        const m          = stream._model_mark(
          new Map([['maxBytes', FabricInt.from(4)]]));
        const reader     = new SeparatedStringReader(stream, true);
        const next       = () =>
          usePublic ? reader.readPublic() : reader.read();

        // `"abc\r"` is exactly 4 bytes: succeeds without peeking `\n`.
        expect(next()).toBe('abc');
        // Next read needs byte 4 (`\n`), exceeding the 4-byte limit.
        expect(() => next()).toThrow(
          "Cannot read past a mark's limit of 4 bytes.");
        expect(m['_model_get isLive']()).toBe(FabricBoolean.TRUE);
        m._model_rewind();
        m._model_release();
        expect(stream._model_readBytes(FabricInt.from(4)))
          .toStrictEqual(new FabricBlob(Utf8.encode('abc\r')));
      }
    });

    test('misbehaving object behind a `Forwarder` raises `MethodResult` (no endless loop)', () => {
      const noOpMark = () => customForwarder({
        rewind:  () => null,
        release: () => null
      }, 'mark');

      const badType = customForwarder({
        'get location': () => locationRecord(),
        'mark':         noOpMark,
        'readSome':     () => new FabricString('nope')
      });

      expect(() => new SeparatedStringReader(badType, true).read())
        .toThrow(FlanRuntimeError);

      let calls = 0;
      const emptyForever = customForwarder({
        'get location': () => locationRecord(),
        'mark':         noOpMark,
        'readSome':     () => {
          calls++;

          return new FabricBlob(new Uint8Array(0));
        }
      });

      expect(() => new SeparatedStringReader(emptyForever, true).read())
        .toThrow('an empty `Blob`');
      expect(calls).toBe(1);
    });
  });

  describe('shortcut vs. public path equivalence', () => {
    const chunkSizes = [1, 2, 3, 7, 64, 65536];

    test.each(chunkSizes)('fast and public paths match identically at chunk size %i', (chunkSize) => {
      const inputs = [
        '',
        '\n',
        '\r\n',
        '\r\r',
        'hello\nworld\r\nfoo\rbar\r',
        'hé\n€\r\n😀\n',
        'a\0b\0\0c',
        Uint8Array.from([0x61, 0x0d, 0x0a, 0xe2, 0x82, 0x21, 0x0a])
      ];

      for (const input of inputs) {
        for (const newline of [true, false]) {
          const { stream: sFast } = rewindableStream(input, chunkSize);
          const { stream: sPub }  = rewindableStream(input, chunkSize);

          expect(drain(sFast, newline, false))
            .toStrictEqual(drain(sPub, newline, true));
        }
      }
    });
  });

  describe('interruption safety (stack overflow / Ctrl-C)', () => {
    test('preserves `#afterCR` and `#owed` when interrupted before consuming chunk 1', () => {
      for (const usePublic of [false, true]) {
        let   calls = 0;
        // Chunk 1 is `"a\r"` (sets `#afterCR = true`); chunk 2 throws before
        // returning `"\nb\n"`.
        const { stream } = rewindableStream('a\r\nb\n', [2, 3], () => {
          calls++;
          if (calls === 2) {
            throw new RangeError('Maximum call stack size exceeded');
          }
        });
        const reader = new SeparatedStringReader(stream, true);
        const next   = () =>
          usePublic ? reader.readPublic() : reader.read();

        expect(next()).toBe('a');
        expect(() => next()).toThrow(RangeError);
        // `#afterCR` stayed true, so the leading `\n` is skipped cleanly.
        expect(next()).toBe('b');
        expect(next()).toBe('');
        expect(next()).toBeNull();
      }
    });

    test('closes stream and refuses plainly when interrupted mid-multi-chunk line', () => {
      for (const usePublic of [false, true]) {
        let   calls = 0;
        // Chunk 1 (`"abc"`) has no break and is consumed; chunk 2 throws.
        const { stream } = rewindableStream('abcdef\nnext\n', 3, () => {
          calls++;
          if (calls === 2) {
            throw new RangeError('Maximum call stack size exceeded');
          }
        });
        const reader = new SeparatedStringReader(stream, true);
        const next   = () =>
          usePublic ? reader.readPublic() : reader.read();

        expect(() => next()).toThrow(RangeError);
        // Refuses plainly rather than returning `"def"` as a whole line.
        expect(() => next()).toThrow('it is closed.');
        expect(stream.rewindState.closed).toBe(true);
      }
    });
  });
});
