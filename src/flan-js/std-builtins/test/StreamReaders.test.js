import {
  FabricArray, FabricBlob, FabricBoolean, FabricInt, FabricPickle, FabricRecord,
  FabricString, FabricSymbol, IotaFactory
} from '@this/data-model';
import { FlanRuntimeError, FlanSyntaxError } from '@this/error';
import {
  FabricDataFormat, FabricDataFormats, FabricFormatReader
} from '@this/std-builtins';
import {
  FabricForwarder, FabricInputStream, FabricRewindableInputStream,
  FabricStreamMark
} from '@this/std-core';
import { StringUtil, Utf8 } from '@this/util';

import { StreamProtocol } from '#p/StreamProtocol';
import { TerminatedStringReader } from '#p/TerminatedStringReader';
import { WholeStreamReader } from '#p/WholeStreamReader';

const TEST_IOTAS = new IotaFactory();

/**
 * Gets a format from `core:dataFormats` by name.
 *
 * @param {string} name The format name.
 * @returns {*} The format.
 */
const format = (name) => FabricDataFormats.RECORD.getElseNull(name);

/**
 * Makes a format's reader of a stream, as its `reader()` does.
 *
 * @param {string} name The format name.
 * @param {*} stream The stream.
 * @param {?Map<string, *>} [keywords] The keyword arguments, or `null` for
 *   none.
 * @returns {*} The reader.
 */
const readerOf = (name, stream, keywords = null) =>
  FabricDataFormat._testing_withIotaFactory(TEST_IOTAS, () =>
    ((keywords === null)
      ? format(name)._model_reader(stream)
      : format(name)._model_reader(stream, keywords)));

/**
 * Makes a byte source over `input` that yields at most `chunkSize` bytes per
 * underlying read (or follows an explicit array of piece sizes).
 *
 * @param {string|Uint8Array|Array<number>} input The bytes or UTF-8 text.
 * @param {number|Array<number>} [chunking] Fixed chunk size or per-read sizes.
 * @param {?() => void} [onRead] Optional hook called before each read.
 * @returns {{ source: import('@this/std-core').ByteSource,
 *   reads: () => number }} The byte source and a read counter.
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
 * Makes a plain `FabricInputStream` over `input`.
 *
 * @param {string|Uint8Array|Array<number>} input The bytes or UTF-8 text.
 * @param {number|Array<number>} [chunking] Chunking policy.
 * @param {string} [name] Stream name.
 * @returns {{ stream: FabricInputStream, reads: () => number }} Stream and read
 *   counter.
 */
const plainStream = (input, chunking = 65536, name = 'test') => {
  const { source, reads } = makeSource(input, chunking);
  const iotas             = new IotaFactory();

  return {
    stream: new FabricInputStream(iotas.makeIota(name), source),
    reads
  };
};

/**
 * Makes a `FabricRewindableInputStream` over `input`.
 *
 * @param {string|Uint8Array|Array<number>} input The bytes or UTF-8 text.
 * @param {number|Array<number>} [chunking] Chunking policy.
 * @param {?() => void} [onRead] Hook called before each underlying read.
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
    stream: new FabricRewindableInputStream(
      iotas.makeIota(name), iotas, plain),
    reads
  };
};

/**
 * Wraps any `FabricObject` (a stream or mark) in a `FabricForwarder` that
 * dispatches public methods through `_model_<name>`, crossing returned
 * `FabricStreamMark`s as `FabricForwarder`s too.
 *
 * @param {*} target The object to forward to.
 * @param {string} [name] Iota name for the forwarder.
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
 * Builds a `FabricForwarder` backed by a plain JS method-handler map, to test
 * arbitrary (including misbehaving) user objects behind a `Forwarder`.
 *
 * @param {Record<string, (...args: Array<*>) => *>} handlers Method handlers.
 * @param {string} [name] Forwarder iota name.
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
 * Makes a valid Flan location record `{ byte, line, column }`.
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
 * Reads all values from a stream through a `FabricFormatReader` using either
 * the same-vat fast path (`_model_read`) or forced public path (`readPublic`),
 * returning each value together with the stream's location right after it (or
 * capturing an error).
 *
 * @param {FabricRewindableInputStream} stream The stream.
 * @param {string} formatName Format name (`'fval1'`, `'json'`, etc.).
 * @param {boolean} usePublic Whether to force `readPublic()`.
 * @returns {{ values: Array<{ value: *, loc: * }>, error: ?{ ctor: *,
 *   message: string } }} Collected trace.
 */
const drainValues = (stream, formatName, usePublic) => {
  const reader = /** @type {FabricFormatReader} */ (
    readerOf(formatName, stream));
  const values = [];

  try {
    for (;;) {
      const value = usePublic ? reader.readPublic() : reader._model_read();

      if (value === null) {
        break;
      }

      values.push({ value, loc: stream.rewindState.location });
    }

    return { values, error: null };
  } catch (e) {
    const err = /** @type {Error} */ (e);

    return {
      values,
      error: {
        ctor:    err.constructor,
        message: err.message
      }
    };
  }
};

/**
 * Reads all terminated strings from a stream using `TerminatedStringReader`,
 * returning each string together with the stream's location right after it (or
 * capturing an error).
 *
 * @param {FabricRewindableInputStream} stream The stream.
 * @param {boolean} newline Whether breaks are newlines rather than null.
 * @param {boolean} usePublic Whether to force `readPublic`.
 * @returns {{ values: Array<{ value: string, loc: * }>, error: ?{ ctor: *,
 *   message: string } }} Collected trace.
 */
const drainSplits = (stream, newline, usePublic) => {
  const values = [];

  try {
    for (;;) {
      const value = usePublic
        ? TerminatedStringReader.readPublic(stream, newline)
        : TerminatedStringReader.read(stream, newline);

      if (value === null) {
        break;
      }

      values.push({ value, loc: stream.rewindState.location });
    }

    return { values, error: null };
  } catch (e) {
    const err = /** @type {Error} */ (e);

    return {
      values,
      error: {
        ctor:    err.constructor,
        message: err.message
      }
    };
  }
};

describe('StreamReaders, FormatReader, and public-method format reading', () => {
  describe('plain vs. rewindable stream argument checks', () => {
    test('`.reader()` rejects a plain `InputStream` before reading a byte', () => {
      const expected =
        'Method `.reader()` needs a `RewindableInputStream`: wrap the stream '
        + 'with `new RewindableInputStream(stream)`, or use `.readToEnd()`.';

      for (const name of ['fval1', 'fvj1', 'json', 'jsonc']) {
        const { stream, reads } = plainStream('123');

        expect(() => readerOf(name, stream)).toThrow(expected);
        expect(reads()).toBe(0);
      }

      for (const split of [
        null, 'newlineSeparated', 'newlineTerminated',
        'nullSeparated', 'nullTerminated'
      ]) {
        const { stream, reads } = plainStream('abc\n');
        const kw                = (split === null)
          ? null
          : new Map([['split', new FabricSymbol(split)]]);

        expect(() => readerOf('string', stream, kw)).toThrow(expected);
        expect(reads()).toBe(0);
      }
    });

    test('`.readToEnd()` accepts a plain `InputStream` and locates errors from read start', () => {
      const { stream: s1 } = plainStream('abc\n[1, ]');

      s1._model_readBytes(FabricInt.from(4)); // consume "abc\n"
      expect(() => format('fval1')._model_readToEnd(s1))
        .toThrow('test:1:3: Trailing comma not allowed.');

      const { stream: s2 } = plainStream('x\n1 + ]');

      s2._model_readBytes(FabricInt.from(2)); // consume "x\n"
      expect(() => format('flanCode')._model_readToEnd(s2))
        .toThrow('test:1:5: Unmatched `]`.');

      const { stream: s3 } = plainStream('x\nhello');

      s3._model_readBytes(FabricInt.from(2));
      expect(format('string')._model_readToEnd(s3))
        .toStrictEqual(new FabricString('hello'));
    });

    test('non-stream arguments get `ArgWrongClass`', () => {
      expect(() => readerOf('fval1', FabricInt.from(1))).toThrow(
        'Argument 1 of `.reader()` must be a `RewindableInputStream`; '
        + 'got a value of class `Int`.');
      expect(() => format('fval1')._model_readToEnd(FabricInt.from(1))).toThrow(
        'Argument 1 of `.readToEnd()` must be an `InputStream`; '
        + 'got a value of class `Int`.');
      expect(() => format('flanCode')._model_readToEnd(FabricInt.from(1)))
        .toThrow(
          'Argument 1 of `.readToEnd()` must be an `InputStream`; '
          + 'got a value of class `Int`.');
    });
  });

  describe('UTF-8 characters split between pieces at every position', () => {
    const cases = [
      { label: '2-byte (é)', char: 'é', len: 2 },
      { label: '3-byte (€)', char: '€', len: 3 },
      { label: '4-byte (😀)', char: '😀', len: 4 }
    ];

    for (const { label, char, len } of cases) {
      test(`${label} split at every byte boundary across value, split, and whole reads`, () => {
        const quoted = `"a${char}b" "${char}"`;
        const line   = `a${char}b\n${char}\n`;
        const qBytes = Utf8.encode(quoted);
        const lBytes = Utf8.encode(line);

        // Split right inside each byte position of the first multi-byte char,
        // plus 1-byte chunks across the whole input.
        /** @type {Array<number|Array<number>>} */
        const splits = [1];

        for (let pos = 1; pos < len; pos++) {
          splits.push([2 + pos, 65536]); // inside `"a<char>`
        }

        for (const chunking of splits) {
          for (const usePublic of [false, true]) {
            const { stream: rVal } = rewindableStream(qBytes, chunking);
            const res              = drainValues(rVal, 'fval1', usePublic);

            expect(res.error).toBeNull();
            expect(res.values.map((v) => v.value)).toStrictEqual([
              new FabricString(`a${char}b`),
              new FabricString(char)
            ]);
            expect(rVal.rewindState.location).toStrictEqual({
              byte:   qBytes.length,
              line:   1,
              column: 10
            });
          }

          for (const usePublic of [false, true]) {
            const { stream: rStr } = rewindableStream(lBytes, chunking);
            const res              = drainSplits(rStr, true, usePublic);

            expect(res.error).toBeNull();
            expect(res.values.map((v) => v.value))
              .toStrictEqual([`a${char}b\n`, `${char}\n`]);
          }

          // Whole reads (`readToEnd`)
          const { stream: rWhole } = rewindableStream(
            Utf8.encode(`"${char}"`), chunking);

          expect(WholeStreamReader.readWhole(rWhole, format('fval1').parser))
            .toStrictEqual(new FabricString(char));

          const { stream: rText } = rewindableStream(lBytes, chunking);

          expect(WholeStreamReader.readRestText(rText).text).toBe(line);
        }
      });
    }

    test('invalid UTF-8 split across 1-byte chunks reports exact byte, line, and column', () => {
      // `1\n` (2 bytes, now line 2 col 1), then `"é` (3 bytes, col 3), then
      // incomplete 3-byte € prefix [0xe2, 0x82] followed by ASCII '!' (0x21).
      const bad = Uint8Array.from([
        0x31, 0x0a, 0x22, 0xc3, 0xa9, 0xe2, 0x82, 0x21, 0x22
      ]);

      for (const usePublic of [false, true]) {
        const { stream: rVal } = rewindableStream(bad, 1);
        const reader           = readerOf('fval1', rVal);
        const next             = () =>
          usePublic ? reader.readPublic() : reader._model_read();

        expect(next()).toStrictEqual(FabricInt.from(1));
        expect(() => next())
          .toThrow('test:2:3: Invalid UTF-8 byte sequence at byte 5.');

        const { stream: rStr } = rewindableStream(bad, 1);

        expect(() => (usePublic
          ? TerminatedStringReader.readPublic(rStr, true)
          : TerminatedStringReader.read(rStr, true)))
          .not.toThrow(); // first line `1\n` is valid UTF-8
        expect(() => (usePublic
          ? TerminatedStringReader.readPublic(rStr, true)
          : TerminatedStringReader.read(rStr, true)))
          .toThrow('test:2:3: Invalid UTF-8 byte sequence at byte 5.');
      }

      // Truncated 4-byte sequence at EOF across 1-byte chunks.
      const trunc = Uint8Array.from([0x22, 0x61, 0xf0, 0x9f, 0x98]);

      for (const usePublic of [false, true]) {
        const { stream } = rewindableStream(trunc, 1);
        const reader     = readerOf('fval1', stream);

        expect(() => (usePublic ? reader.readPublic() : reader._model_read()))
          .toThrow('test:1:3: Invalid UTF-8 byte sequence at byte 2.');
      }
    });

    test('invalid UTF-8 after each kind of line break is located as in the whole, split anywhere, by every reader', () => {
      // One FVAL1 value over lines ending in `\r`, `\r\n`, and `\n`, with the
      // invalid byte in a string on line 4, at column 4; one at the very
      // start; and one deep in a long value, of 30,000 lines ending in each
      // kind of break in turn, on line 30,001, at column 4.
      const head   = Utf8.encode('[1,\r2,\r\n3,\n"ab');
      const breaks = ['\n', '\r\n', '\r'];
      const lines  = ['['];

      for (let i = 0; i < 30_000; i++) {
        lines.push(`"\u00e9",${breaks[i % 3]}`);
      }

      const longHead = Utf8.encode(`${lines.join('')}"ab`);

      /** @type {Array<[Uint8Array, string, ?Array<number|Array<number>>]>} */
      const inputs = [
        [
          Uint8Array.from([...head, 0xff, 0x22, 0x5d]),
          `test:4:4: Invalid UTF-8 byte sequence at byte ${head.length}.`,
          null
        ],
        [
          Uint8Array.from([0xff, 0x31]),
          'test:1:1: Invalid UTF-8 byte sequence at byte 0.',
          null
        ],
        [
          Uint8Array.from([...longHead, 0xff, 0x22, 0x5d]),
          `test:30001:4: Invalid UTF-8 byte sequence at byte ${longHead.length}.`,
          [4093, 65536]
        ]
      ];

      /** @type {Array<[string, (stream: *) => *]>} */
      const readers = [
        ['value', (s) => readerOf('fval1', s)._model_read()],
        ['value (public)', (s) => readerOf('fval1', s).readPublic()],
        ['whole', (s) => WholeStreamReader.readWhole(s, format('fval1').parser)],
        ['whole text', (s) => WholeStreamReader.readRestText(s)]
      ];

      for (const [bytes, message, sizes] of inputs) {
        expect(() => Utf8.decode(bytes, 'test')).toThrow(message);

        /** @type {Array<number|Array<number>>} */
        const chunkings = sizes ?? [1];

        if (sizes === null) {
          for (let split = 1; split < bytes.length; split++) {
            chunkings.push([split, 65536]);
          }
        }

        for (const chunking of chunkings) {
          for (const [label, read] of readers) {
            const { stream } = rewindableStream(bytes, chunking);
            let   caught     = /** @type {?Error} */ (null);

            try {
              read(stream);
            } catch (e) {
              caught = /** @type {Error} */ (e);
            }

            expect([label, chunking, caught?.message])
              .toStrictEqual([label, chunking, message]);
          }
        }
      }
    });
  });

  describe('`flanCode`', () => {
    test('is held to the bound on strings, as text read as one string is', () => {
      const text = 'const a = 1\n=> a';
      const read = () => format('flanCode')._model_readToEnd(
        rewindableStream(text, 4).stream);

      expect(() => StringUtil._testing_withMaxLength(10, read))
        .toThrow('Text too long: more than 10 UTF-16 code units.');
      expect(read()).toBeInstanceOf(FabricPickle);
    });
  });

  describe('`\\r\\n` split between pieces', () => {
    test('split `\\r\\n` counts as one line in `location`, split strings, and parser error locations', () => {
      const text = '1\r\n2\r\n[1, @]';

      // Split right between `\r` and `\n`: "1\r" | "\n2\r" | "\n[1, @]"
      const chunking = [2, 3, 65536];

      for (const usePublic of [false, true]) {
        const { stream } = rewindableStream(text, chunking);
        const res        = drainValues(stream, 'fval1', usePublic);

        expect(res.values).toStrictEqual([
          { value: FabricInt.from(1), loc: { byte: 1, line: 1, column: 2 } },
          { value: FabricInt.from(2), loc: { byte: 4, line: 2, column: 2 } }
        ]);
        expect(res.error?.ctor).toBe(FlanSyntaxError);
        expect(res.error?.message).toMatch(/^test:3:6:/);
      }

      for (const usePublic of [false, true]) {
        const { stream } = rewindableStream('a\r\nb\r\nc\rd', [2, 3, 3, 65536]);
        const res        = drainSplits(stream, true, usePublic);

        expect(res.error).toBeNull();
        expect(res.values).toStrictEqual([
          { value: 'a\r\n', loc: { byte: 3, line: 2, column: 1 } },
          { value: 'b\r\n', loc: { byte: 6, line: 3, column: 1 } },
          { value: 'c\r',   loc: { byte: 8, line: 4, column: 1 } },
          { value: 'd',     loc: { byte: 9, line: 4, column: 2 } }
        ]);
      }
    });

    test('bare `\\r` followed by EOF splits cleanly across chunk boundary', () => {
      for (const usePublic of [false, true]) {
        const { stream } = rewindableStream('abc\r', [4, 1]);
        const res        = drainSplits(stream, true, usePublic);

        expect(res.error).toBeNull();
        expect(res.values).toStrictEqual([
          { value: 'abc\r', loc: { byte: 4, line: 2, column: 1 } }
        ]);
      }
    });

    test('error locations agree with `stream.location` after a byte read takes bare `\\r` of `\\r\\n`', () => {
      // `1\r\n]`: after `1` and `readByte()` (`\r`), `location` is line 2,
      // column 1, and stays line 2 after `\n`, so `]` must be at `test:2:1:`.
      for (const chunk of [1, 2, 64]) {
        for (const mode of ['fast', 'public', 'forwarder', 'toEnd', 'toEndFwd']) {
          const { stream } = rewindableStream('1\r\n]', chunk);
          const fval1      = format('fval1');

          expect(readerOf('fval1', stream)._model_read())
            .toStrictEqual(FabricInt.from(1));
          expect(stream._model_readByte()).toStrictEqual(FabricInt.from(0x0d));
          expect(stream.rewindState.location)
            .toStrictEqual({ byte: 2, line: 2, column: 1 });

          const run = () => {
            if (mode === 'fast') {
              return readerOf('fval1', stream)._model_read();
            } else if (mode === 'public') {
              return readerOf('fval1', stream).readPublic();
            } else if (mode === 'forwarder') {
              return readerOf('fval1', forwardTo(stream, 'test'))._model_read();
            } else if (mode === 'toEnd') {
              return fval1._model_readToEnd(stream);
            }

            return fval1._model_readToEnd(forwardTo(stream, 'test'));
          };

          expect(run).toThrow('test:2:1: Unmatched `]`.');
        }
      }

      // Contrast with `1\n\n]`: second `\n` IS a new line -> `test:3:1:`.
      for (const mode of ['fast', 'public', 'forwarder', 'toEnd', 'toEndFwd']) {
        const { stream } = rewindableStream('1\n\n]', 2);
        const fval1      = format('fval1');

        expect(readerOf('fval1', stream)._model_read())
          .toStrictEqual(FabricInt.from(1));
        expect(stream._model_readByte()).toStrictEqual(FabricInt.from(0x0a));

        const run = () => {
          if (mode === 'fast') {
            return readerOf('fval1', stream)._model_read();
          } else if (mode === 'public') {
            return readerOf('fval1', stream).readPublic();
          } else if (mode === 'forwarder') {
            return readerOf('fval1', forwardTo(stream, 'test'))._model_read();
          } else if (mode === 'toEnd') {
            return fval1._model_readToEnd(stream);
          }

          return fval1._model_readToEnd(forwardTo(stream, 'test'));
        };

        expect(run).toThrow('test:3:1: Unmatched `]`.');
      }

      // Invalid UTF-8 after `\r` + `\n` in `string.readToEnd` and null-split
      // `string.reader` also locates at `test:2:1:` across all paths.
      const badBytes = Uint8Array.from([0x31, 0x0d, 0x0a, 0xff, 0x00]);
      const nullTerm = new Map([['split', new FabricSymbol('nullTerminated')]]);
      const nullSep  = new Map([['split', new FabricSymbol('nullSeparated')]]);

      for (const mode of ['toEnd', 'toEndFwd', 'nullTermFast', 'nullTermPub',
        'nullSepFast', 'nullSepPub']) {
        const { stream } = rewindableStream(badBytes, 2);
        const strFmt     = format('string');

        expect(stream._model_readByte()).toStrictEqual(FabricInt.from(0x31));
        expect(stream._model_readByte()).toStrictEqual(FabricInt.from(0x0d));

        const run = () => {
          if (mode === 'toEnd') {
            return strFmt._model_readToEnd(stream);
          } else if (mode === 'toEndFwd') {
            return strFmt._model_readToEnd(forwardTo(stream, 'test'));
          } else if (mode === 'nullTermFast') {
            return readerOf('string', stream, nullTerm)._model_read();
          } else if (mode === 'nullTermPub') {
            return readerOf('string', stream, nullTerm).readPublic();
          } else if (mode === 'nullSepFast') {
            return readerOf('string', stream, nullSep)._model_read();
          }

          return readerOf('string', stream, nullSep).readPublic();
        };

        expect(run).toThrow('test:2:1: Invalid UTF-8 byte sequence at byte 3.');
      }
    });

    test('`indexOfBreak()` finds breaks across doubling windows for `\\n`, `\\r`, and `\\0`', () => {
      for (const pos of [0, 1, 63, 64, 65, 191, 192, 193, 500, 4096]) {
        for (const byte of [0x0a, 0x0d]) {
          const buf = new Uint8Array(pos + 200);

          buf.fill(0x61);
          buf[pos] = byte;
          expect(StreamProtocol.indexOfBreak(buf, true)).toBe(pos);
        }
      }

      // Picks whichever of `\r` or `\n` comes first even across windows.
      const crBeforeLf = new Uint8Array(300).fill(0x61);

      crBeforeLf[100] = 0x0d;
      crBeforeLf[200] = 0x0a;
      expect(StreamProtocol.indexOfBreak(crBeforeLf, true)).toBe(100);

      const lfBeforeCr = new Uint8Array(300).fill(0x61);

      lfBeforeCr[100] = 0x0a;
      lfBeforeCr[200] = 0x0d;
      expect(StreamProtocol.indexOfBreak(lfBeforeCr, true)).toBe(100);

      expect(StreamProtocol.indexOfBreak(new Uint8Array(500).fill(0x61), true))
        .toBe(-1);
    });
  });

  describe('slow pipe: returns a value as soon as it has ended', () => {
    /**
     * Makes a gated source that yields chunks from `queue` and throws if read
     * when `queue` is empty (proving the reader did NOT pull another chunk).
     *
     * @returns {{ stream: FabricRewindableInputStream,
     *   push: (s: string) => void, end: () => void, reads: () => number }}
     *   Gated stream controller.
     */
    const gatedStream = () => {
      /** @type {Array<?Uint8Array>} */
      const queue = [];
      let   reads = 0;
      const iotas = new IotaFactory();
      const plain = new FabricInputStream(iotas.makeIota('pipe'), {
        read: (buffer) => {
          if (queue.length === 0) {
            throw new Error('reader pulled past the end of the current item');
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
    ])('value format returns immediately once value ends ($label)', ({ usePublic, wrapFwd }) => {
      const g      = gatedStream();
      const target = wrapFwd ? forwardTo(g.stream, 'pipe') : g.stream;
      const reader = readerOf('fval1', target);
      const read   = () =>
        usePublic ? reader.readPublic() : reader._model_read();

      // Whitespace-delimited integer ends at space without a 2nd read.
      g.push('123 ');
      expect(read()).toStrictEqual(FabricInt.from(123));
      expect(g.reads()).toBe(1);

      // Self-delimited string ends at closing quote without a 2nd read.
      g.push('"ok"');
      expect(read()).toStrictEqual(new FabricString('ok'));
      expect(g.reads()).toBe(2);

      // Next value arrives later, then EOF.
      g.push(' 456');
      g.end();
      expect(read()).toStrictEqual(FabricInt.from(456));
      expect(read()).toBeNull();
    });

    test.each([
      { label: 'fast path', usePublic: false, wrapFwd: false },
      { label: 'public path', usePublic: true, wrapFwd: false },
      { label: 'through Forwarder', usePublic: false, wrapFwd: true }
    ])('`@newlineTerminated` returns immediately at `\\n`, and waits 1 byte after bare `\\r` ($label)', ({ usePublic, wrapFwd }) => {
      const g      = gatedStream();
      const target = wrapFwd ? forwardTo(g.stream, 'pipe') : g.stream;
      const read   = () => usePublic
        ? TerminatedStringReader.readPublic(target, true)
        : TerminatedStringReader.read(target, true);

      g.push('first\n');
      expect(read()).toBe('first\n');
      expect(g.reads()).toBe(1);

      // Bare `\r` at chunk end waits for 1 more byte (terminated splits).
      g.push('second\r');
      g.push('third\n');
      expect(read()).toBe('second\r');
      expect(g.reads()).toBe(3); // chunk "second\r" + peek "t" from "third\n"

      // Remainder `"third\n"` is still intact (was rewound / kept).
      expect(read()).toBe('third\n');

      g.end();
      expect(read()).toBeNull();
    });
  });

  describe('big value peak memory (rolling marks / block trimming)', () => {
    test('multi-MiB FVAL1 array stays within a few 64 KiB blocks on both fast and public paths', () => {
      // Build a >1.2 MiB FVAL1 array (~20 blocks of 64 KiB).
      const count = 200_000;
      const parts = ['['];

      for (let i = 0; i < count; i++) {
        if (i > 0) {
          parts.push(',');
        }

        parts.push(String(i));
      }

      parts.push(']');

      const bigBytes = Utf8.encode(parts.join(''));

      expect(bigBytes.length).toBeGreaterThan(1_000_000);

      for (const usePublic of [false, true]) {
        let peakBlocks = 0;

        /** @type {?FabricRewindableInputStream} */
        let stream    = null;
        const created = rewindableStream(bigBytes, 65536, () => {
          if (stream !== null) {
            peakBlocks = Math.max(
              peakBlocks, stream._testing_historyBlockCount());
          }
        });

        stream = created.stream;

        const reader = readerOf('fval1', stream);
        const value  = usePublic ? reader.readPublic() : reader._model_read();

        expect(value).toBeInstanceOf(FabricArray);
        expect(/** @type {FabricArray} */ (value).length).toBe(count);
        expect(peakBlocks).toBeLessThanOrEqual(4);
        expect(stream._testing_historyBlockCount()).toBe(0);
      }
    });

    test('multi-MiB single line stays within 2 blocks on both fast and public paths', () => {
      const bigLine = Utf8.encode(`${'x'.repeat(1_000_000)}\nnext\n`);

      for (const usePublic of [false, true]) {
        let peakBlocks = 0;

        /** @type {?FabricRewindableInputStream} */
        let stream    = null;
        const created = rewindableStream(bigLine, 65536, () => {
          if (stream !== null) {
            peakBlocks = Math.max(
              peakBlocks, stream._testing_historyBlockCount());
          }
        });

        stream = created.stream;

        const line1 = usePublic
          ? TerminatedStringReader.readPublic(stream, true)
          : TerminatedStringReader.read(stream, true);

        expect(line1?.length).toBe(1_000_001);
        expect(peakBlocks).toBeLessThanOrEqual(2);
        // Trailing "next\n" may sit in 1 buffered block until read.
        expect(stream._testing_historyBlockCount()).toBeLessThanOrEqual(1);

        const line2 = usePublic
          ? TerminatedStringReader.readPublic(stream, true)
          : TerminatedStringReader.read(stream, true);

        expect(line2).toBe('next\n');
        expect(stream._testing_historyBlockCount()).toBe(0);
      }
    });
  });

  describe('marks after a failed read, nested limits, and two readers on one stream', () => {
    test('failed read leaves caller mark live and releases all reader marks', () => {
      const failCases = [
        { label: 'syntax error', bytes: Utf8.encode('[1, ]'), limit: null },
        {
          label: 'UTF-8 error',
          bytes: Uint8Array.from([0x22, 0xff, 0x22]),
          limit: null
        },
        {
          label: 'MarkLimitExceeded',
          bytes: Utf8.encode('1234567890'),
          limit: 4
        }
      ];

      for (const { bytes, limit } of failCases) {
        for (const usePublic of [false, true]) {
          // 1. With caller mark: caller mark stays live and rewinds cleanly.
          const { stream: s1 } = rewindableStream(bytes, 3);
          const kw             = (limit === null)
            ? undefined
            : new Map([['maxBytes', FabricInt.from(limit)]]);
          const callerMark     = s1._model_mark(kw);
          const r1             = readerOf('fval1', s1);

          expect(() => (usePublic ? r1.readPublic() : r1._model_read()))
            .toThrow();

          expect(callerMark['_model_get isLive']()).toBe(FabricBoolean.TRUE);
          callerMark._model_rewind();
          expect(s1.rewindState.position).toBe(0);
          callerMark._model_release();
          expect(s1._model_readAll()).toStrictEqual(new FabricBlob(bytes));
          expect(s1.rewindState.historyBytes).toBe(0);

          // 2. Without caller mark (when limit is null): reader leaves 0 marks.
          if (limit === null) {
            const { stream: s2 } = rewindableStream(bytes, 3);
            const r2             = readerOf('fval1', s2);

            expect(() => (usePublic ? r2.readPublic() : r2._model_read()))
              .toThrow();

            // Drain any buffered lookahead and confirm no leaked mark remains.
            s2._model_readAll();
            expect(s2.rewindState.historyBytes).toBe(0);
          }
        }
      }
    });

    test('nested limits: tighter inner holds, releasing restores outer, mid-series tighter limit invalidates cache', () => {
      for (const usePublic of [false, true]) {
        const { stream } = rewindableStream('123 456789012345', 64);
        const outer      = stream._model_mark(
          new Map([['maxBytes', FabricInt.from(20)]]));
        const reader     = readerOf('fval1', stream);
        const read       = () =>
          usePublic ? reader.readPublic() : reader._model_read();

        expect(read()).toStrictEqual(FabricInt.from(123));

        // Now place a tighter inner mark mid-series (position 3, maxBytes 4).
        const inner = stream._model_mark(
          new Map([['maxBytes', FabricInt.from(4)]]));

        expect(() => read()).toThrow(
          "Cannot read past a mark's limit of 4 bytes.");
        expect(inner['_model_get isLive']()).toBe(FabricBoolean.TRUE);

        // Rewind to inner, release inner: outer's 20-byte limit now governs.
        inner._model_rewind();
        inner._model_release();

        expect(read()).toStrictEqual(FabricInt.from(456789012345n));
        expect(read()).toBeNull();

        outer._model_rewind();
        outer._model_release();
        expect(read()).toStrictEqual(FabricInt.from(123));
      }
    });

    test('two readers of different formats interleave cleanly on one stream', () => {
      for (const usePublic of [false, true]) {
        const { stream } = rewindableStream(
          '1 {"a": 2}\nline\n@sym [3]', 4);
        const fvalReader = readerOf('fval1', stream);
        const jsonReader = readerOf('json', stream);
        const strReader  = readerOf('string', stream);
        const next       = (/** @type {FabricFormatReader} */ r) =>
          usePublic ? r.readPublic() : r._model_read();

        expect(next(fvalReader)).toStrictEqual(FabricInt.from(1));
        expect(next(jsonReader)).toStrictEqual(
          new FabricRecord([['a', format('json')._model_parse(
            new FabricString('2'))]]));
        // Consume the `\n` before `"line\n"` via `strReader`.
        expect(next(strReader)).toStrictEqual(new FabricString(''));
        expect(next(strReader)).toStrictEqual(new FabricString('line'));
        expect(next(fvalReader)).toStrictEqual(new FabricSymbol('sym'));
        expect(next(jsonReader)).toBeInstanceOf(FabricArray);
        expect(next(fvalReader)).toBeNull();
      }
    });
  });

  describe('reads through a `Forwarder` and misbehaving targets', () => {
    test('all readable formats work through a `Forwarder` to a `RewindableInputStream`', () => {
      const { stream: rVal } = rewindableStream('10 20', 2);
      const valReader        = readerOf('fval1', forwardTo(rVal));

      expect(valReader._model_read()).toStrictEqual(FabricInt.from(10));
      expect(valReader._model_read()).toStrictEqual(FabricInt.from(20));
      expect(valReader._model_read()).toBeNull();

      const { stream: rJson } = rewindableStream('{"a":1}', 3);

      expect(format('json')._model_readToEnd(forwardTo(rJson)))
        .toStrictEqual(new FabricRecord([
          ['a', format('json')._model_parse(new FabricString('1'))]
        ]));

      const { stream: rCode } = rewindableStream('=> 42', 2);
      const ast               = format('flanCode')
        ._model_readToEnd(forwardTo(rCode));

      expect(ast.tag).toStrictEqual(new FabricSymbol('core.flan.ast.Block@1'));

      const { stream: rStr } = rewindableStream('hi\nthere\n', 2);
      const splitKw          = new Map([
        ['split', new FabricSymbol('newlineTerminated')]
      ]);
      const strReader        = readerOf('string', forwardTo(rStr), splitKw);

      expect(strReader._model_read()).toStrictEqual(new FabricString('hi\n'));
      expect(strReader._model_read())
        .toStrictEqual(new FabricString('there\n'));
      expect(strReader._model_read()).toBeNull();
    });

    test('`Forwarder` to plain `InputStream` fails `.reader().read()` before reading, succeeds on `.readToEnd()`', () => {
      const { stream: p1, reads } = plainStream('123');
      const r1                    = readerOf('fval1', forwardTo(p1));

      expect(() => r1._model_read()).toThrow(
        'Cannot call `."get location"()` on a value of class `InputStream`.');
      expect(reads()).toBe(0);

      // `.readToEnd()` works and locates errors from `{ 0, 1, 1 }`.
      const { stream: p2 } = plainStream('x\n[1, @]');

      p2._model_readBytes(FabricInt.from(2));
      expect(() => format('fval1')._model_readToEnd(forwardTo(p2)))
        .toThrow('test:1:6: Expected an identifier.');
    });

    test('misbehaving object behind a `Forwarder`: wrong types throw `MethodResult`', () => {
      const noOpMark = () => customForwarder({
        rewind:  () => null,
        release: () => null
      }, 'mark');

      // 1. `location` returns non-Record
      const badLoc1 = customForwarder({
        'get location': () => FabricInt.from(1)
      });

      expect(() => readerOf('fval1', badLoc1)._model_read())
        .toThrow(FlanRuntimeError);
      expect(() => readerOf('fval1', badLoc1)._model_read())
        .toThrow(
          'The result of `."get location"()` must be a `Record` with `byte`, `line`, and `column`; got a value of class `Int`.');

      // 2. `location` returns Record with out-of-range fields
      const badLoc2 = customForwarder({
        'get location': () => locationRecord(-1, 1, 1)
      });

      expect(() => readerOf('fval1', badLoc2)._model_read())
        .toThrow('a `Record` with out-of-range fields');

      // 3. `mark()` returns non-mark (`Int`)
      const badMark = customForwarder({
        'get location': () => locationRecord(),
        'mark':         () => FabricInt.from(99)
      });

      expect(() => readerOf('fval1', badMark)._model_read())
        .toThrow(
          'The result of `.mark()` must be a `StreamMark`; got a value of class `Int`.');

      // 4. `readSome()` returns wrong type (`String`)
      const badReadSomeType = customForwarder({
        'get location': () => locationRecord(),
        'mark':         noOpMark,
        'readSome':     () => new FabricString('oops')
      });

      expect(() => readerOf('fval1', badReadSomeType)._model_read())
        .toThrow(
          'The result of `.readSome()` must be a `Blob` or `void`; got a value of class `String`.');

      // 5. `readBytes()` returns wrong length during rewind-and-advance
      let readCount = 0;
      const badReadBytes = customForwarder({
        'get location': () => locationRecord(),
        'mark':         noOpMark,
        'readSome':     () => {
          readCount++;

          return (readCount === 1)
            ? new FabricBlob(Utf8.encode('123 456'))
            : null;
        },
        'readBytes': () => new FabricBlob(Utf8.encode('1')) // asked 3, got 1
      });

      expect(() => readerOf('fval1', badReadBytes)._model_read())
        .toThrow(
          'The result of `.readBytes()` must be a `Blob` of 3 bytes; got a `Blob` of 1 byte.');

      // 6. As 5, with one byte asked for
      readCount = 0;
      const badReadByte = customForwarder({
        'get location': () => locationRecord(),
        'mark':         noOpMark,
        'readSome':     () => {
          readCount++;

          return (readCount === 1) ? new FabricBlob(Utf8.encode('1 2')) : null;
        },
        'readBytes': () => null
      });

      expect(() => readerOf('fval1', badReadByte)._model_read())
        .toThrow(
          'The result of `.readBytes()` must be a `Blob` of 1 byte; got `void`.');
    });

    test('misbehaving object behind a `Forwarder`: oversized `Blob` throws `MethodResult`', () => {
      const oversized = customForwarder({
        'get location': () => locationRecord(),
        'mark':         () => customForwarder({
          rewind:  () => null,
          release: () => null
        }, 'mark'),
        'readSome': ([maxBytes]) => {
          const n = Number(/** @type {FabricInt} */ (maxBytes).value);

          return new FabricBlob(new Uint8Array(n + 1).fill(0x31));
        }
      });

      expect(() => readerOf('fval1', oversized)._model_read())
        .toThrow(
          /The result of `\.readSome\(\)` must be a `Blob` of at most \d+ bytes; got a `Blob` of \d+ bytes\./);
      expect(() => readerOf('string', oversized,
        new Map([['split', new FabricSymbol('newlineTerminated')]]))
        ._model_read()).toThrow(FlanRuntimeError);
    });

    test('misbehaving object behind a `Forwarder`: empty `Blob` forever throws `MethodResult` immediately (no endless loop)', () => {
      let calls = 0;
      const emptyForever = customForwarder({
        'get location': () => locationRecord(),
        'mark':         () => customForwarder({
          rewind:  () => null,
          release: () => null
        }, 'mark'),
        'readSome': () => {
          calls++;

          return new FabricBlob(new Uint8Array(0));
        }
      });

      expect(() => readerOf('fval1', emptyForever)._model_read())
        .toThrow(
          'The result of `.readSome()` must be a non-empty `Blob` or `void`; got an empty `Blob`.');
      expect(calls).toBe(1);

      calls = 0;
      expect(() => readerOf('string', emptyForever,
        new Map([['split', new FabricSymbol('newlineTerminated')]]))
        ._model_read()).toThrow('an empty `Blob`');
      expect(calls).toBe(1);

      calls = 0;
      expect(() => format('fval1')._model_readToEnd(emptyForever))
        .toThrow('an empty `Blob`');
      expect(calls).toBe(1);
    });
  });

  describe('shortcut vs. public path equivalence', () => {
    const chunkSizes = [1, 2, 3, 7, 64, 65536];

    test.each(chunkSizes)('value series match identically at chunk size %i', (chunkSize) => {
      const inputs = [
        '',
        '   \r\n  // comment\n  ',
        '1 2 "héllo 😀"\r\n[1, 2, {a: "€"}]\n@sym',
        '1 2\r\n[1, @bad]',
        Uint8Array.from([0x31, 0x20, 0x22, 0xc3, 0xa9, 0xff, 0x22])
      ];

      for (const input of inputs) {
        for (const fmt of ['fval1', 'json', 'jsonc']) {
          const { stream: sFast } = rewindableStream(input, chunkSize);
          const { stream: sPub }  = rewindableStream(input, chunkSize);

          expect(drainValues(sFast, fmt, false))
            .toStrictEqual(drainValues(sPub, fmt, true));
        }
      }
    });

    test.each(chunkSizes)('split strings (`@newlineTerminated`, `@nullTerminated`) match identically at chunk size %i', (chunkSize) => {
      const inputs = [
        '',
        'hello\nworld\r\nfoo\rbar\r',
        'hé\n€\r\n😀',
        'a\0b\0\0c',
        Uint8Array.from([0x61, 0x0a, 0xe2, 0x82, 0x21, 0x0a])
      ];

      for (const input of inputs) {
        for (const newline of [true, false]) {
          const { stream: sFast } = rewindableStream(input, chunkSize);
          const { stream: sPub }  = rewindableStream(input, chunkSize);

          expect(drainSplits(sFast, newline, false))
            .toStrictEqual(drainSplits(sPub, newline, true));
        }
      }
    });
  });
});
