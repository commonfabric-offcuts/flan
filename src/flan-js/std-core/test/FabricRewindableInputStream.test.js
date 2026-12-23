import { DebugStringifier } from '@this/codec-debug';
import {
  FabricBlob, FabricBoolean, FabricClass, FabricInt, FabricIota,
  FabricObject, FabricRecord, FabricString, IotaFactory
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { FabricDataFormat, FabricDataFormats } from '@this/std-builtins';
import {
  FabricInputStream, FabricRewindableInputStream, FabricStreamMark
} from '@this/std-core';
import { Utf8 } from '@this/util';

/**
 * Makes a byte source over `bytes`, yielding at most `chunk` bytes per read.
 *
 * @param {string|Array<number>|Uint8Array} input The input.
 * @param {number} [chunk] Maximum bytes per read.
 * @returns {import('@this/std-core').ByteSource} The byte source.
 */
const sourceOver = (input, chunk = Infinity) => {
  const all = (typeof input === 'string')
    ? Utf8.encode(input)
    : Uint8Array.from(input);
  let at = 0;

  return {
    read: (buffer) => {
      const count = Math.min(buffer.length, all.length - at, chunk);

      buffer.set(all.subarray(at, at + count));
      at += count;

      return count;
    }
  };
};

/**
 * Makes a plain `FabricInputStream` over `input`.
 *
 * @param {string|Array<number>|Uint8Array} input The input.
 * @param {?string} [name] Stream name (default `'stdin'`).
 * @param {number} [chunk] Maximum bytes per read.
 * @returns {FabricInputStream} The plain stream.
 */
const plainStream = (input, name = 'stdin', chunk = Infinity) =>
  new FabricInputStream(
    new FabricIota(0n, name ?? undefined), sourceOver(input, chunk));

/**
 * Makes a `FabricRewindableInputStream` wrapping a fresh plain stream.
 *
 * @param {string|Array<number>|Uint8Array} input The input.
 * @param {?string} [name] Stream name (default `'stdin'`).
 * @param {number} [chunk] Maximum bytes per read.
 * @returns {{ plain: FabricInputStream,
 *   rewindable: FabricRewindableInputStream, iotas: IotaFactory }} The
 *   streams and iota factory.
 */
const wrappedStream = (input, name = 'stdin', chunk = Infinity) => {
  const iotas      = new IotaFactory();
  const plain      = plainStream(input, name, chunk);
  const rewindable = new FabricRewindableInputStream(
    iotas.makeIota(plain.name ?? undefined), iotas, plain);

  return { plain, rewindable, iotas };
};

/**
 * Calls `.mark()` with an optional `maxBytes` keyword map.
 *
 * @param {FabricRewindableInputStream} stream The rewindable stream.
 * @param {import('@this/data-model').BaseFabricValue} [maxBytes] Optional
 *   `maxBytes` value.
 * @returns {FabricStreamMark} The mark.
 */
const markOf = (stream, maxBytes = undefined) => (maxBytes === undefined)
  ? stream._model_mark()
  : stream._model_mark(new Map([['maxBytes', maxBytes]]));

describe('FabricRewindableInputStream and FabricStreamMark', () => {
  test('class hierarchy, sealing, `instanceof`, and `debug` form', () => {
    expect(FabricInputStream.CLASS.isSealed).toBe(true);
    expect(FabricRewindableInputStream.CLASS.isSealed).toBe(false);
    expect(FabricStreamMark.CLASS.isSealed).toBe(false);
    expect(FabricRewindableInputStream.CLASS.superclass)
      .toBe(FabricInputStream.CLASS);
    expect(FabricRewindableInputStream.CLASS.metaclass.superclass)
      .toBe(FabricInputStream.CLASS.metaclass);
    expect(FabricStreamMark.CLASS.superclass).toBe(FabricClass.OBJECT);

    const { plain, rewindable } = wrappedStream('abc', 'stdin');
    const mark                  = markOf(rewindable);

    expect(rewindable).toBeInstanceOf(FabricInputStream);
    expect(rewindable).toBeInstanceOf(FabricObject);
    expect(FabricRewindableInputStream.CLASS.isInstance(rewindable)).toBe(true);
    expect(FabricInputStream.CLASS.isInstance(rewindable)).toBe(true);
    expect(FabricRewindableInputStream.CLASS.isInstance(plain)).toBe(false);
    expect(FabricStreamMark.CLASS.isInstance(mark)).toBe(true);
    expect(FabricClass.OBJECT.isInstance(mark)).toBe(true);

    expect(DebugStringifier.stringify(rewindable, 'compact'))
      .toBe('#RewindableInputStream(stdin)');
    expect(DebugStringifier.stringify(mark, 'compact'))
      .toBe(`#StreamMark(${mark.iota.sequence})`);

    const unnamed = wrappedStream('abc', null).rewindable;

    expect(DebugStringifier.stringify(unnamed, 'compact'))
      .toBe(`#RewindableInputStream(${unnamed.iota.sequence})`);
  });

  test('validates constructor arguments', () => {
    const iotas = new IotaFactory();
    const iota  = iotas.makeIota();
    const plain = plainStream('a');

    expect(() => new FabricRewindableInputStream(
      iota, /** @type {*} */ (null), plain)).toThrow(FlanArgError);
    expect(() => new FabricRewindableInputStream(
      iota, iotas, /** @type {*} */ (null))).toThrow(FlanArgError);
    expect(() => new FabricStreamMark(
      iota, /** @type {*} */ (null), /** @type {*} */ ({}), null))
      .toThrow(FlanArgError);
  });

  test('works with all data formats, rewinds, and preserves error locations', () => {
    const testIotas = new IotaFactory();

    const { rewindable } = wrappedStream('header\n{"a": 1}\n{ b: 2 }\nrest');
    const readWith       = (/** @type {string} */ name) =>
      FabricDataFormat._testing_withIotaFactory(testIotas, () =>
        /** @type {*} */ (FabricDataFormats.forNameElseNull(name))
          ._model_reader(rewindable))._model_read();

    const header = /** @type {FabricString} */ (readWith('string'));

    expect(header.value).toBe('header');

    const m1 = markOf(rewindable, FabricInt.from(1024));

    expect(readWith('json')).not.toBeNull();
    m1._model_release();

    const m2 = markOf(rewindable, FabricInt.from(1024));

    expect(() => readWith('json')).toThrow();
    m2._model_rewind();
    expect(readWith('fval1')).not.toBeNull();
    m2._model_release();

    expect(/** @type {FabricInt} */ (rewindable._model_readByte()).value)
      .toBe(10n);

    const rest = /** @type {FabricString} */ (readWith('string'));

    expect(rest.value).toBe('rest');
  });

  test('validates `maxBytes` option and throws catalogued problem errors', () => {
    const { rewindable } = wrappedStream('abcdef');

    expect(() => markOf(rewindable, FabricString.from('5'))).toThrow(
      new FlanRuntimeError(
        'Keyword argument `maxBytes` must be an `Int`; got a value of class `String`.'));
    expect(() => markOf(rewindable, FabricInt.from(-1))).toThrow(
      new FlanRuntimeError(
        'Keyword argument `maxBytes` must not be negative; got `-1`.'));

    // Huge integer behaves as unbounded (like `readBytes`).
    const big = markOf(rewindable, new FabricInt(1n << 80n));

    expect(/** @type {FabricBlob} */ (
      rewindable._model_readBytes(FabricInt.from(3))).value.length).toBe(3);
    big._model_rewind();
    big._model_release();

    // `maxBytes: 0` fails with `MarkLimitExceeded`.
    const zero = markOf(rewindable, FabricInt.from(0));
    let   caught = null;

    try {
      rewindable._model_readByte();
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(FlanRuntimeError);
    expect(/** @type {FlanRuntimeError} */ (caught).problem).toStrictEqual({
      name:  'MarkLimitExceeded',
      facts: { limit: 0 }
    });
    expect(zero['_model_get isLive']()).toBe(FabricBoolean.TRUE);
    zero._model_release();
    expect(zero['_model_get isLive']()).toBe(FabricBoolean.FALSE);

    // Rewinding a released mark throws `MarkReleased`.
    let releasedErr = null;

    try {
      zero._model_rewind();
    } catch (e) {
      releasedErr = e;
    }

    expect(releasedErr).toBeInstanceOf(FlanRuntimeError);
    expect(/** @type {FlanRuntimeError} */ (releasedErr).problem)
      .toStrictEqual({
        name:  'MarkReleased',
        facts: {}
      });
  });

  test('wrapping a wrapper shares state with a fresh `iota` and loses no bytes', () => {
    const { rewindable: r1, iotas } = wrappedStream('abcdef');
    const r2 = new FabricRewindableInputStream(
      iotas.makeIota(r1.name ?? undefined), iotas, r1);

    expect(r2.equals(r1)).toBe(false);
    expect(r2.source).toBe(r1.source);

    const m = markOf(r2);

    expect(/** @type {FabricInt} */ (r2._model_readByte()).value).toBe(0x61n);
    expect(/** @type {FabricInt} */ (r1._model_readByte()).value).toBe(0x62n);
    m._model_rewind();
    expect(/** @type {FabricInt} */ (r1._model_readByte()).value).toBe(0x61n);
    m._model_release();
    expect(Utf8.decode(r1._model_readAll().value)).toBe('bcdef');
  });

  test('closing either stream closes both, invalidates marks, and preserves `location`', () => {
    const { plain, rewindable } = wrappedStream('a\nbcdef');
    const m                     = markOf(rewindable);

    rewindable._model_readBytes(FabricInt.from(2));
    expect(m['_model_get isLive']()).toBe(FabricBoolean.TRUE);

    plain._model_close();
    expect(rewindable.closed).toBe(true);
    expect(m['_model_get isLive']()).toBe(FabricBoolean.FALSE);
    expect(rewindable['_model_get isTerminal']()).toBe(FabricBoolean.FALSE);
    expect(rewindable['_model_get location']()).toStrictEqual(new FabricRecord([
      ['byte', FabricInt.from(2)],
      ['column', FabricInt.from(1)],
      ['line', FabricInt.from(2)]
    ]));
    expect(() => m._model_rewind())
      .toThrow('Cannot read from `stdin`: it is closed.');
    expect(() => markOf(rewindable))
      .toThrow('Cannot read from `stdin`: it is closed.');
    expect(rewindable._testing_historyBytes()).toBe(0);
  });

  test('`readSome()` on a rewindable stream obeys short reads, marks, and limits', () => {
    const { rewindable } = wrappedStream('abcdef', 'stdin', 2);
    const m              = markOf(rewindable, FabricInt.from(3));

    // Source yields 2 bytes; `readSome(10)` returns them without waiting.
    expect(Utf8.decode(/** @type {FabricBlob} */ (
      rewindable._model_readSome(FabricInt.from(10))).value)).toBe('ab');
    // Only 1 byte remains under `maxBytes: 3`, so `readSome(10)` gives 'c'.
    expect(Utf8.decode(/** @type {FabricBlob} */ (
      rewindable._model_readSome(FabricInt.from(10))).value)).toBe('c');
    // Further read exceeds `maxBytes: 3`.
    expect(() => rewindable._model_readSome(FabricInt.from(10)))
      .toThrow('Cannot read past a mark\'s limit of 3 bytes.');

    // Rewinding replays cleanly and `maxBytes: 0` fails on non-empty input.
    m._model_rewind();
    expect(Utf8.decode(/** @type {FabricBlob} */ (
      rewindable._model_readSome(FabricInt.from(2))).value)).toBe('ab');
    m._model_release();

    const z = markOf(rewindable, FabricInt.from(0));

    expect(/** @type {FabricBlob} */ (
      rewindable._model_readSome(FabricInt.from(0))).value.length).toBe(0);
    expect(() => rewindable._model_readSome(FabricInt.from(1)))
      .toThrow('Cannot read past a mark\'s limit of 0 bytes.');
    z._model_release();

    expect(Utf8.decode(rewindable._model_readAll().value)).toBe('cdef');
    expect(rewindable._model_readSome(FabricInt.from(4))).toBeNull();
  });

  test('`location` starts at `{ byte: 0, column: 1, line: 1 }` even over partly-read stream', () => {
    const iotas = new IotaFactory();
    const plain = plainStream('skip\n\r\nx');

    plain._model_readBytes(FabricInt.from(5));

    const r = new FabricRewindableInputStream(
      iotas.makeIota('stdin'), iotas, plain);

    const loc = () => {
      const rec = r['_model_get location']();

      return {
        byte:   Number(/** @type {FabricInt} */ (rec.getElseNull('byte')).value),
        line:   Number(/** @type {FabricInt} */ (rec.getElseNull('line')).value),
        column: Number(/** @type {FabricInt} */ (rec.getElseNull('column')).value)
      };
    };

    expect(loc()).toStrictEqual({ byte: 0, line: 1, column: 1 });
    const m = markOf(r);

    r._model_readByte(); // '\r'
    expect(loc()).toStrictEqual({ byte: 1, line: 2, column: 1 });
    r._model_readByte(); // '\n' (same break as '\r')
    expect(loc()).toStrictEqual({ byte: 2, line: 2, column: 1 });
    r._model_readByte(); // 'x'
    expect(loc()).toStrictEqual({ byte: 3, line: 2, column: 2 });
    m._model_rewind();
    expect(loc()).toStrictEqual({ byte: 0, line: 1, column: 1 });
    m._model_release();
  });
});
