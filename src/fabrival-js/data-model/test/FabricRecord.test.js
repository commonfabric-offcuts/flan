import {
  BaseFabricValue, FabricArray, FabricBoolean, FabricFunction, FabricInt,
  FabricIota, FabricRecord, FabricString, FabricSymbol
} from '@this/data-model';
import { FabrivalArgError, FabrivalRuntimeError } from '@this/error';

const int = (n) => new FabricInt(BigInt(n));
const str = (s) => new FabricString(s);
const sym = (s) => new FabricSymbol(s);

/**
 * Makes a record from `[key, value]` pairs, each value a JS number made an
 * `int`.
 *
 * @param {...Array<*>} pairs The pairs.
 * @returns {FabricRecord} The record.
 */
const rec = (...pairs) => new FabricRecord(
  pairs.map(([key, n]) => [key, int(n)]));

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
      .toThrow(FabrivalArgError);
  });

  test('throws an argument error for a value that is not a value', () => {
    expect(() => new FabricRecord([['a', int(1)], ['b', 2n]]))
      .toThrow(FabrivalArgError);
    expect(() => new FabricRecord([['b', int(1)], ['a', 2n]]))
      .toThrow(FabrivalArgError);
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

describe('the model method `op ?[]`', () => {
  const record = rec(['a', 1], ['b', 2]);

  test.each`
    label               | key           | expected
    ${'a symbol key'}   | ${sym('a')}   | ${1n}
    ${'a string key'}   | ${str('b')}   | ${2n}
    ${'an absent key'}  | ${sym('c')}   | ${null}
    ${'an empty key'}   | ${str('')}    | ${null}
  `('gets the property, or `null` (for `void`) for $label', ({ key, expected }) => {
    const got = record['_model_op ?[]'](key);

    if (expected === null) {
      expect(got).toBeNull();
    } else {
      expect(/** @type {FabricInt} */ (got).value).toBe(expected);
    }
  });

  test('gets the value itself, not a copy', () => {
    expect(record['_model_op ?[]'](sym('a'))).toBe(record.getElseNull('a'));
  });

  test('throws `op []`\'s error for a key that is neither a symbol nor a string', () => {
    expect(() => record['_model_op ?[]'](int(1))).toThrow(new FabrivalRuntimeError(
      'Record key must be a `symbol` or `string`; got a value of type `int`.'));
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

describe('`with`', () => {
  test('is variadic', () => {
    expect(BaseFabricValue.isVariadic(
      FabricRecord.prototype._model_with)).toBe(true);
  });

  test('lays the pairs over the properties, a later pair winning', () => {
    const result = rec(['a', 1], ['c', 3])._model_with(
      sym('b'), int(2), str('a'), int(9), sym('b'), int(4));

    expect(pairsOf(result)).toStrictEqual([['a', 9], ['b', 4], ['c', 3]]);
  });

  test('returns this record, not a copy, where nothing changes', () => {
    const record = rec(['a', 1], ['b', 2]);

    expect(record._model_with()).toBe(record);
    expect(record._model_with(sym('a'), int(1))).toBe(record);
    expect(record._model_with(str('b'), int(2), sym('a'), int(1)))
      .toBe(record);
    expect(record._model_with(sym('a'), int(2))).not.toBe(record);
    expect(record._model_with(sym('z'), int(1))).not.toBe(record);
  });

  test('takes a key alone as that key with no value: this record', () => {
    const record = rec(['a', 1]);

    expect(record._model_with(sym('a'))).toBe(record);
    expect(record._model_with(str('z'))).toBe(record);
    expect(() => record._model_with(int(1))).toThrow(
      new FabrivalRuntimeError('Argument 1 of `.with()` must be a value of'
        + ' type `symbol` or `string`; got `int`.'));
  });

  test('throws a runtime error for an odd number of arguments', () => {
    expect(() => rec()._model_with(sym('a'), int(1), sym('b'))).toThrow(
      new FabrivalRuntimeError(
        'Method `.with()` takes one argument or an even number of them; got 3.'));
  });

  test('throws a runtime error for a key of the wrong type', () => {
    let error = null;

    try {
      rec()._model_with(sym('a'), int(1), int(2), int(3));
    } catch (e) {
      error = /** @type {FabrivalRuntimeError} */ (e);
    }

    expect(error?.message).toBe('Argument 3 of `.with()` must be a value of'
      + ' type `symbol` or `string`; got `int`.');
    expect(error?.arg).toStrictEqual({ method: 'with', index: 3 });
  });
});

describe('`without`', () => {
  test('is variadic', () => {
    expect(BaseFabricValue.isVariadic(
      FabricRecord.prototype._model_without)).toBe(true);
  });

  test('leaves out the given keys, absent ones being no matter', () => {
    const result = rec(['a', 1], ['b', 2], ['c', 3])._model_without(
      sym('a'), str('c'), sym('z'));

    expect(pairsOf(result)).toStrictEqual([['b', 2]]);
  });

  test('returns this record, not a copy, where no key given is present', () => {
    const record = rec(['a', 1]);

    expect(record._model_without()).toBe(record);
    expect(record._model_without(sym('z'), str('y'))).toBe(record);
    expect(record._model_without(sym('a'))).not.toBe(record);
  });

  test('throws a runtime error for a key of the wrong type', () => {
    expect(() => rec(['a', 1])._model_without(sym('a'), int(1))).toThrow(
      new FabrivalRuntimeError('Argument 2 of `.without()` must be a value of'
        + ' type `symbol` or `string`; got `int`.'));
  });
});

describe('`overlay`', () => {
  test('is variadic', () => {
    expect(BaseFabricValue.isVariadic(
      FabricRecord.prototype._model_overlay)).toBe(true);
  });

  test('lays the records over this one in order, a later one winning', () => {
    const result = rec(['a', 1], ['b', 2])._model_overlay(
      rec(['b', 3], ['c', 4]), rec(['c', 5]), rec());

    expect(pairsOf(result)).toStrictEqual([['a', 1], ['b', 3], ['c', 5]]);
  });

  test('returns a record given, not a copy, where the result is that record',
    () => {
      const record = rec(['a', 1]);
      const empty  = rec();

      expect(record._model_overlay()).toBe(record);
      expect(record._model_overlay(empty, rec())).toBe(record);
      expect(empty._model_overlay(empty, record, rec())).toBe(record);
      expect(empty._model_overlay()).toBe(empty);
      expect(record._model_overlay(record)).not.toBe(record);
    });

  test('converts an argument which is not a record by `as`', () => {
    const pairs = new FabricArray([
      new FabricRecord([['key', sym('b')], ['value', int(9)]])
    ]);
    const result = rec(['a', 1])._model_overlay(pairs);

    expect(result.size).toBe(2);
    expect(valueAt(result, 'b')).toBe(9n);
    expect(rec()._model_overlay(new FabricArray([])).size).toBe(0);
  });

  test('throws a runtime error for an argument that does not convert', () => {
    const array = new FabricArray([int(1)]);
    let   error = null;

    try {
      rec()._model_overlay(rec(), array);
    } catch (e) {
      error = e;
    }

    const caught = /** @type {FabrivalRuntimeError} */ (error);

    expect(caught).toBeInstanceOf(FabrivalRuntimeError);
    expect(caught.message).toBe('Cannot convert an `array` to `record`:'
      + ' element 0 is not a `{ key, value }` record.');
    expect(caught.arg).toStrictEqual({ method: 'overlay', index: 2 });
    expect(() => rec()._model_overlay(int(1))).toThrow(
      'Cannot convert a value of type `int` to `record`.');
  });
});

describe('`keys`', () => {
  test('is the keys as symbols, in the order of their names', () => {
    const keys = rec(['zip', 3], ['apple', 1], ['Mango', 2])._model_keys();

    expect(keys).toBeInstanceOf(FabricArray);
    expect(keys.length).toBe(3);
    expect([0, 1, 2].map((i) =>
      /** @type {FabricSymbol} */ (keys.getElseNull(i)).string))
      .toStrictEqual(['Mango', 'apple', 'zip']);
  });

  test('is empty for an empty record', () => {
    expect(rec()._model_keys().length).toBe(0);
  });
});

describe('`forEach`', () => {
  test('calls the function with each key and value, in key order', () => {
    const calls = [];
    const fn    = new FabricFunction(new FabricIota(-5n, 'f'), 2,
      (key, value) => {
        const name = /** @type {FabricSymbol} */ (key).string;
        const n    = /** @type {FabricInt} */ (value).value;

        calls.push([name, n]);
        return null;
      });

    expect(rec(['b', 2], ['a', 1])._model_forEach(fn)).toBeNull();
    expect(calls).toStrictEqual([['a', 1n], ['b', 2n]]);
  });

  test('throws a runtime error for an argument that is not a function', () => {
    expect(() => rec(['a', 1])._model_forEach(str('f'))).toThrow(
      new FabrivalRuntimeError('Argument 1 of `.forEach()` must be an object'
        + ' of class `Function`; got a value of type `string`.'));
  });
});

describe('the model method `map`', () => {
  /**
   * Makes a function of two arguments from a JS function of the key's name
   * and the value.
   *
   * @param {function(string, BaseFabricValue): ?BaseFabricValue} body The
   *   body.
   * @returns {FabricFunction} The function.
   */
  const fn = (body) => new FabricFunction(new FabricIota(-5n, 'f'), 2,
    (key, value) => body(/** @type {FabricSymbol} */ (key).string, value));

  const record = new FabricRecord([
    ['b', FabricInt.from(2)], ['a', FabricInt.from(1)], ['c', FabricInt.from(3)]
  ]);

  /**
   * Gets a record's properties as `[name, number]` pairs, in key order.
   *
   * @param {FabricRecord} r The record.
   * @returns {Array<Array<*>>} The pairs.
   */
  const propertiesOf = (r) => {
    const result = [];

    for (const [key, value] of r.entries()) {
      result.push([key, Number(/** @type {FabricInt} */ (value).value)]);
    }

    return result;
  };

  test('maps each value, in key order', () => {
    const calls  = [];
    const result = record._model_map(fn((key, value) => {
      calls.push(key);
      return FabricInt.from(/** @type {FabricInt} */ (value).value + 10n);
    }));

    expect(calls).toStrictEqual(['a', 'b', 'c']);
    expect(propertiesOf(result)).toStrictEqual([['a', 11], ['b', 12], ['c', 13]]);
  });

  test('leaves out the key of a `void` result', () => {
    const result =
      record._model_map(fn((key, value) => ((key === 'b') ? null : value)));

    expect(propertiesOf(result)).toStrictEqual([['a', 1], ['c', 3]]);
  });

  test('is the record itself when every result is its value', () => {
    expect(record._model_map(fn((key_unused, value) => value)))
      .toBe(record);
  });

  test('rejects an argument that is not a function', () => {
    expect(() => record._model_map(new FabricString('f'))).toThrow(
      new FabrivalRuntimeError('Argument 1 of `.map()` must be an object'
        + ' of class `Function`; got a value of type `string`.'));
  });
});

describe('the model method `filter`', () => {
  /**
   * Makes a function of two arguments from a JS function of the key's name
   * and the value.
   *
   * @param {function(string, BaseFabricValue): ?BaseFabricValue} body The
   *   body.
   * @returns {FabricFunction} The function.
   */
  const fn = (body) => new FabricFunction(new FabricIota(-5n, 'f'), 2,
    (key, value) => body(/** @type {FabricSymbol} */ (key).string, value));

  const record = new FabricRecord([
    ['b', FabricInt.from(20)], ['a', FabricInt.from(1)], ['c', FabricInt.from(3)]
  ]);

  /**
   * Gets a record's properties as `[name, number]` pairs, in key order.
   *
   * @param {FabricRecord} r The record.
   * @returns {Array<Array<*>>} The pairs.
   */
  const propertiesOf = (r) => {
    const result = [];

    for (const [key, value] of r.entries()) {
      result.push([key, Number(/** @type {FabricInt} */ (value).value)]);
    }

    return result;
  };

  test('keeps the properties yielding `true`, in key order', () => {
    const calls  = [];
    const result = record._model_filter(fn((key, value) => {
      calls.push(key);
      return FabricBoolean.from(/** @type {FabricInt} */ (value).value < 10n);
    }));

    expect(calls).toStrictEqual(['a', 'b', 'c']);
    expect(propertiesOf(result)).toStrictEqual([['a', 1], ['c', 3]]);
  });

  test('is the record itself when nothing is left out', () => {
    expect(record._model_filter(fn(() => FabricBoolean.TRUE))).toBe(record);
  });

  test('rejects a `void` result', () => {
    expect(() => record._model_filter(fn(() => null))).toThrow(
      new FabrivalRuntimeError('The result of the function given to'
        + ' `.filter()` must be a `boolean`; got `void`.'));
  });

  test('rejects an argument that is not a function', () => {
    expect(() => record._model_filter(new FabricString('f'))).toThrow(
      new FabrivalRuntimeError('Argument 1 of `.filter()` must be an object'
        + ' of class `Function`; got a value of type `string`.'));
  });
});
