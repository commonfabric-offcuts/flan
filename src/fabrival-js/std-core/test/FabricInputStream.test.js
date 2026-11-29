import {
  BaseFabricValue, FabricBlob, FabricInt, FabricIota, FabricObject,
  FabricString, FabricSymbol
} from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { FabricInputStream } from '@this/std-core';

/**
 * Makes a byte source over the given bytes, which gives at most `chunk`
 * bytes per read, and records the size of each buffer it is asked to fill.
 *
 * @param {Array<number>|Uint8Array} bytes The bytes.
 * @param {number} [chunk] The most bytes per read.
 * @returns {{ source: { read: (buffer: Uint8Array) => number },
 *   reads: Array<number> }} The source and the record.
 */
const sourceOver = (bytes, chunk = Infinity) => {
  const all   = Uint8Array.from(bytes);
  const reads = [];
  let   at    = 0;

  const source = {
    read: (buffer) => {
      const count = Math.min(buffer.length, all.length - at, chunk);

      reads.push(buffer.length);
      buffer.set(all.subarray(at, at + count));
      at += count;

      return count;
    }
  };

  return { source, reads };
};

/**
 * Makes an input stream over the given bytes.
 *
 * @param {Array<number>|Uint8Array} bytes The bytes.
 * @param {number} [chunk] The most bytes per read of its source.
 * @returns {FabricInputStream} The stream.
 */
const streamOver = (bytes, chunk = Infinity) => new FabricInputStream(
  new FabricIota(-5n, 'in'), sourceOver(bytes, chunk).source);

/**
 * Reads up to a count of bytes from a stream, as `readBytes()`.
 *
 * @param {FabricInputStream} stream The stream.
 * @param {number|bigint} count The count.
 * @returns {?BaseFabricValue} What it gives.
 */
const readBytes = (stream, count) =>
  stream._model_readBytes(FabricInt.from(count));

/**
 * Gets the bytes of a blob, as an array of numbers.
 *
 * @param {?BaseFabricValue} blob The blob.
 * @returns {Array<number>} The bytes.
 */
const bytesOf = (blob) => {
  expect(blob).toBeInstanceOf(FabricBlob);

  const { value } = /** @type {FabricBlob} */ (blob);

  return [...value];
};

describe('FabricInputStream', () => {
  test('is an object of the class `inputStream`', () => {
    const iota   = new FabricIota(-5n, 'in');
    const stream = new FabricInputStream(iota, sourceOver([]).source);

    expect(stream).toBeInstanceOf(FabricObject);
    expect(stream.typeName).toBe('object');
    expect(stream.name).toBe('in');
    expect(stream.iota).toBe(iota);
    expect(FabricInputStream.CLASS_NAME).toBe('inputStream');
    expect(stream['_model_get class']())
      .toStrictEqual(new FabricSymbol('inputStream'));
    expect(Object.isFrozen(stream)).toBe(true);
    expect(stream.equals(stream)).toBe(true);
    expect(stream.equals(streamOver([]))).toBe(false);
  });

  test('checks its source', () => {
    const iota = new FabricIota(-5n);

    expect(() => new FabricInputStream(iota, /** @type {*} */ (null)))
      .toThrow(FabrivalArgumentError);
    expect(() => new FabricInputStream(iota, /** @type {*} */ ({})))
      .toThrow(FabrivalArgumentError);
  });

  test('reads nothing until a method asks', () => {
    const { source, reads } = sourceOver([1, 2]);

    new FabricInputStream(new FabricIota(-5n), source);
    expect(reads).toStrictEqual([]);
  });

  test('`readByte()` gives each byte as an `int`, then no value', () => {
    const stream = streamOver([0, 1, 255, 128]);

    for (const byte of [0n, 1n, 255n, 128n]) {
      const got = stream._model_readByte();

      expect(got).toBeInstanceOf(FabricInt);
      expect(/** @type {FabricInt} */ (got).value).toBe(byte);
    }

    expect(stream._model_readByte()).toBeNull();
    expect(stream._model_readByte()).toBeNull();
  });

  test('`readBytes()` gives up to the count, fewer only at the end, then no value', () => {
    const stream = streamOver([1, 2, 3, 4, 5]);

    expect(bytesOf(readBytes(stream, 2))).toStrictEqual([1, 2]);
    expect(bytesOf(readBytes(stream, 10))).toStrictEqual([3, 4, 5]);
    expect(readBytes(stream, 1)).toBeNull();
    expect(bytesOf(readBytes(stream, 0))).toStrictEqual([]);
  });

  test('`readBytes()` reads until it has the count, across a source\'s short reads', () => {
    const stream = streamOver([1, 2, 3, 4, 5, 6, 7], 2);

    expect(bytesOf(readBytes(stream, 5)))
      .toStrictEqual([1, 2, 3, 4, 5]);
    expect(bytesOf(readBytes(stream, 5)))
      .toStrictEqual([6, 7]);
  });

  test('`readBytes(0)` reads nothing', () => {
    const { source, reads } = sourceOver([1]);
    const stream = new FabricInputStream(new FabricIota(-5n), source);

    expect(bytesOf(readBytes(stream, 0))).toStrictEqual([]);
    expect(reads).toStrictEqual([]);
  });

  test('`readBytes()` takes a count larger than any input', () => {
    const stream = streamOver([1, 2]);

    expect(bytesOf(readBytes(stream, 2n ** 80n)))
      .toStrictEqual([1, 2]);
  });

  test('`readBytes()` checks its count', () => {
    const stream = streamOver([1]);

    expect(() => stream._model_readBytes(new FabricString('1')))
      .toThrow(FabrivalRuntimeError);
    expect(() => stream._model_readBytes(new FabricString('1')))
      .toThrow('Argument 1 of `.readBytes()` must be a value of type `int`; got `string`.');
    expect(() => readBytes(stream, -1))
      .toThrow('Argument 1 of `.readBytes()` must not be negative; got `-1`.');
  });

  test('`readAll()` gives the rest, then an empty `blob`', () => {
    const stream = streamOver([1, 2, 3], 1);

    expect(/** @type {FabricInt} */ (stream._model_readByte()).value).toBe(1n);
    expect(bytesOf(stream._model_readAll())).toStrictEqual([2, 3]);
    expect(bytesOf(stream._model_readAll())).toStrictEqual([]);
    expect(stream._model_readByte()).toBeNull();
  });

  test('stops asking its source once it has said the input ended', () => {
    const { source, reads } = sourceOver([1]);
    const stream = new FabricInputStream(new FabricIota(-5n), source);

    stream._model_readAll();
    const count = reads.length;

    stream._model_readAll();
    stream._model_readByte();
    readBytes(stream, 3);
    expect(reads).toHaveLength(count);
  });

  test('keeps its place across reads of a long input, as many reads of the source', () => {
    const length = 300_000;
    const bytes  = new Uint8Array(length).map((v_unused, i) => i % 251);
    const stream = streamOver(bytes, 1000);
    const first  = bytesOf(readBytes(stream, 100_001));
    const byte   = /** @type {FabricInt} */ (stream._model_readByte()).value;
    const rest   = bytesOf(stream._model_readAll());

    expect(first).toStrictEqual([...bytes.subarray(0, 100_001)]);
    expect(byte).toBe(BigInt(bytes[100_001]));
    expect(rest).toStrictEqual([...bytes.subarray(100_002)]);
  });

  test('a blob it gives does not change as it reads on', () => {
    const stream = streamOver([1, 2, 3, 4], 1);
    const first  = readBytes(stream, 2);

    stream._model_readAll();
    expect(bytesOf(first)).toStrictEqual([1, 2]);
  });
});
