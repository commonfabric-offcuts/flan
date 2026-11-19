import { FabricInt, FabricRecord, FabricString } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

const int = (n) => new FabricInt(BigInt(n));
const str = (s) => new FabricString(s);

/**
 * Gets the JS value of a property, the value of a `FabricInt` or a
 * `FabricString`.
 *
 * @param {FabricRecord} record The record.
 * @param {string} key The key, which the record must have.
 * @returns {*} The value's own JS value.
 */
const valueAt = (record, key) =>
  /** @type {FabricInt|FabricString} */ (record.getElseNull(key)).value;

/**
 * Gets a record's properties as `[key, value]` pairs, each value its own JS
 * value (see {@link valueAt}), as a JS number for an `int`.
 *
 * @param {FabricRecord} record The record.
 * @returns {Array<Array<*>>} The pairs, in the record's order.
 */
const pairsOf = (record) => [...record.keys()].map((key) => {
  const value = valueAt(record, key);

  return [key, (typeof value === 'bigint') ? Number(value) : value];
});

/**
 * Makes the keys of a large record, `k` and a zero-padded number, in order.
 *
 * @param {number} count How many.
 * @returns {Array<string>} The keys.
 */
const keysOf = (count) => Array.from({ length: count },
  (_unused, i) => `k${String(i).padStart(String(count).length, '0')}`);

describe('constructor', () => {
  test('takes entries in key order', () => {
    const record = new FabricRecord([['a', int(1)], ['b', int(2)]]);

    expect(record.size).toBe(2);
    expect(pairsOf(record)).toStrictEqual([['a', 1], ['b', 2]]);
  });

  test('puts entries in any other order into key order', () => {
    const record =
      new FabricRecord([['c', int(3)], ['a', int(1)], ['b', int(2)]]);

    expect(pairsOf(record)).toStrictEqual([['a', 1], ['b', 2], ['c', 3]]);
  });

  test('keeps the last of the entries of a key', () => {
    // In key order but for the repeat, and out of order too.
    expect(pairsOf(new FabricRecord(
      [['a', int(1)], ['b', int(2)], ['b', int(3)]])))
      .toStrictEqual([['a', 1], ['b', 3]]);
    expect(pairsOf(new FabricRecord(
      [['b', int(1)], ['a', int(2)], ['b', int(3)], ['b', int(4)]])))
      .toStrictEqual([['a', 2], ['b', 4]]);
  });

  test('orders keys by code point, not by UTF-16 code unit', () => {
    // `U+FF5E` is one code unit, after the surrogates; `U+10000` is two
    // code units, from the surrogates, and after `U+FF5E` by code point.
    const record = new FabricRecord(
      [['\u{10000}', int(1)], ['～', int(2)], ['a', int(3)]]);

    expect([...record.keys()]).toStrictEqual(['a', '～', '\u{10000}']);
  });

  test('takes an iterable of entries', () => {
    const record =
      new FabricRecord(new Map([['b', int(1)], ['a', int(2)]]).entries());

    expect(pairsOf(record)).toStrictEqual([['a', 2], ['b', 1]]);
  });

  test('makes an empty record of no entries', () => {
    const record = new FabricRecord([]);

    expect(record.size).toBe(0);
    expect([...record.entries()]).toStrictEqual([]);
    expect(record.getElseNull('a')).toBeNull();
    expect(record.equals(new FabricRecord([]))).toBe(true);
  });

  test('throws an argument error for a key that is not a string', () => {
    expect(() => new FabricRecord([['a', int(1)], [1, int(2)]]))
      .toThrow(FabrivalArgumentError);
  });

  test('throws an argument error for a value that is not a value', () => {
    expect(() => new FabricRecord([['a', int(1)], ['b', 2n]]))
      .toThrow(FabrivalArgumentError);
    expect(() => new FabricRecord([['b', int(1)], ['a', 2n]]))
      .toThrow(FabrivalArgumentError);
  });
});

describe('size and the model method `get size`', () => {
  test('are the count of properties, each key counted once', () => {
    const record =
      new FabricRecord([['b', int(1)], ['a', int(2)], ['b', int(3)]]);

    expect(record.size).toBe(2);
    expect(record['_model_get size']().value).toBe(2n);
  });
});

describe('getElseNull()', () => {
  test('gets the value of a key, or `null` for an absent one', () => {
    const record =
      new FabricRecord([['b', int(1)], ['a', int(2)], ['c', int(3)]]);

    expect(valueAt(record, 'a')).toBe(2n);
    expect(valueAt(record, 'c')).toBe(3n);
    expect(record.getElseNull('d')).toBeNull();
    expect(record.getElseNull('')).toBeNull();
  });
});

describe('keys() and entries()', () => {
  test('visit the properties in key order', () => {
    const record =
      new FabricRecord([['b', str('x')], ['a', str('y')], ['10', str('z')]]);

    expect([...record.keys()]).toStrictEqual(['10', 'a', 'b']);
    expect(pairsOf(record))
      .toStrictEqual([['10', 'z'], ['a', 'y'], ['b', 'x']]);
    expect([...record.entries()].map(([key, value]) => [key, value]))
      .toStrictEqual([...record.keys()].map((key) =>
        [key, record.getElseNull(key)]));
  });

  test('visit the properties anew on each call', () => {
    const record = new FabricRecord([['a', int(1)], ['b', int(2)]]);

    expect([...record.keys()]).toStrictEqual([...record.keys()]);
    expect(pairsOf(record)).toStrictEqual(pairsOf(record));
  });
});

describe('equals()', () => {
  const record = (...pairs) =>
    new FabricRecord(pairs.map(([key, n]) => [key, int(n)]));

  test('is true of records of the same properties, however built', () => {
    expect(record(['a', 1], ['b', 2]).equals(record(['b', 2], ['a', 1])))
      .toBe(true);
  });

  test('is false of records which differ in a key, a value, or size', () => {
    const base = record(['a', 1], ['b', 2]);

    expect(base.equals(record(['a', 1], ['c', 2]))).toBe(false);
    expect(base.equals(record(['a', 1], ['b', 3]))).toBe(false);
    expect(base.equals(record(['a', 1]))).toBe(false);
    expect(base.equals(record(['a', 1], ['b', 2], ['c', 3]))).toBe(false);
  });
});

describe('a large record', () => {
  test.each([2 ** 14, 2 ** 16])('of %i properties, built in key order and '
    + 'out of it, is the same record', (count) => {
    const keys     = keysOf(count);
    const inOrder  = new FabricRecord(keys.map((key, i) => [key, int(i)]));
    const reversed =
      new FabricRecord(keys.map((key, i) => [key, int(i)]).reverse());

    expect(inOrder.size).toBe(count);
    expect(reversed.size).toBe(count);
    expect([...reversed.keys()]).toStrictEqual(keys);
    expect(valueAt(inOrder, keys[count - 1])).toBe(BigInt(count - 1));
    expect(reversed.equals(inOrder)).toBe(true);
  });
});
