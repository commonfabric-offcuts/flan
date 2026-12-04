import { Fval1Parser } from '@this/codec-fval1';
import {
  Coercion, FabricArray, FabricBlob, FabricInt, FabricRecord, FabricString,
  FabricSymbol
} from '@this/data-model';
import { FabrivalRuntimeError } from '@this/error';

const sym   = (s) => new FabricSymbol(s);
const value = (text) => Fval1Parser.parseOne(text);

/**
 * Checks that a value equals the value an FVAL1 text is.
 *
 * @param {*} actual The value.
 * @param {string} expected The FVAL1 text.
 */
const expectValue = (actual, expected) => {
  expect(actual.equals(value(expected))).toBe(true);
};

/**
 * Gets what a function throws.
 *
 * @param {() => *} fn The function.
 * @returns {*} What it threw, or `null` if it returned.
 */
const thrownBy = (fn) => {
  try {
    fn();
  } catch (e) {
    return e;
  }

  return null;
};

describe('coerce()', () => {
  test('a value already of the type is itself', () => {
    const array = value('[1, 2]');

    expect(Coercion.coerce(array, sym('array'))).toBe(array);
  });

  test.each`
    from                      | type        | expected
    ${'"a😀b"'}               | ${'array'}  | ${'["a","😀","b"]'}
    ${'""'}                   | ${'array'}  | ${'[]'}
    ${'#0x[01ff]'}            | ${'array'}  | ${'[1,255]'}
    ${'#0x[]'}                | ${'array'}  | ${'[]'}
    ${'{ b: 2, a: 1 }'}       | ${'array'}  | ${'[{key:@a,value:1},{key:@b,value:2}]'}
    ${'{}'}                   | ${'array'}  | ${'[]'}
    ${'["a", "😀"]'}          | ${'string'} | ${'"a😀"'}
    ${'[]'}                   | ${'string'} | ${'""'}
    ${'[1, 255, 0]'}          | ${'blob'}   | ${'#0x[01ff00]'}
    ${'[]'}                   | ${'blob'}   | ${'#0x[]'}
    ${'[{ key: @a, value: [1] }, { value: 2, key: @b }]'} | ${'record'} | ${'{a:[1],b:2}'}
    ${'[]'}                   | ${'record'} | ${'{}'}
  `('$from as @$type is $expected', ({ from, type, expected }) => {
    expectValue(Coercion.coerce(value(from), sym(type)), expected);
  });

  test('a lone surrogate is one code point, both ways', () => {
    const lone   = new FabricString('x\udc00y');
    const array  = /** @type {FabricArray} */ (
      Coercion.coerce(lone, sym('array')));
    const middle = /** @type {FabricString} */ (array.getElseNull(1));

    expect(array.length).toBe(3);
    expect(middle.value).toBe('\udc00');
    expect(/** @type {FabricString} */ (
      Coercion.coerce(array, sym('string'))).value).toBe('x\udc00y');
  });

  test('round trips', () => {
    for (const fval of ['"héllo 😀"', '#0x[00017f80ff]', '{ a: 1, "b c": [2] }']) {
      const original = value(fval);
      const array    = Coercion.coerce(original, sym('array'));
      const back     = Coercion.coerce(array, sym(original.typeName));

      expect(back.equals(original)).toBe(true);
    }
  });

  test.each`
    from                                   | type        | message
    ${'["ab"]'}                            | ${'string'} | ${'Cannot convert an `array` to `string`: element 0 is not a one-code-point `string`.'}
    ${'["a", 1]'}                          | ${'string'} | ${'Cannot convert an `array` to `string`: element 1 is not a one-code-point `string`.'}
    ${'["a", void]'}                       | ${'string'} | ${'Cannot convert an `array` to `string`: element 1 is a hole.'}
    ${'[1, 256]'}                          | ${'blob'}   | ${'Cannot convert an `array` to `blob`: element 1 is not an `int` from 0 to 255.'}
    ${'[-1]'}                              | ${'blob'}   | ${'Cannot convert an `array` to `blob`: element 0 is not an `int` from 0 to 255.'}
    ${'[1.]'}                              | ${'blob'}   | ${'Cannot convert an `array` to `blob`: element 0 is not an `int` from 0 to 255.'}
    ${'[void * 2, 1]'}                     | ${'blob'}   | ${'Cannot convert an `array` to `blob`: element 0 is a hole.'}
    ${'[1]'}                               | ${'record'} | ${'Cannot convert an `array` to `record`: element 0 is not a `{ key, value }` record.'}
    ${'[{ key: @a }]'}                     | ${'record'} | ${'Cannot convert an `array` to `record`: element 0 is not a `{ key, value }` record.'}
    ${'[{ key: @a, value: 1, x: 2 }]'}     | ${'record'} | ${'Cannot convert an `array` to `record`: element 0 is not a `{ key, value }` record.'}
    ${'[{ k: @a, value: 1 }]'}             | ${'record'} | ${'Cannot convert an `array` to `record`: element 0 is not a `{ key, value }` record.'}
    ${'[{ key: "a", value: 1 }]'}          | ${'record'} | ${'Cannot convert an `array` to `record`: the `key` of element 0 is not a `symbol`.'}
    ${'[{ key: @a, value: 1 }, { key: @b, value: 2 }, { key: @a, value: 3 }]'} | ${'record'} | ${'Cannot convert an `array` to `record`: elements 0 and 2 have the same `key`.'}
    ${'5'}                                 | ${'array'}  | ${'Cannot convert a value of type `int` to `array`.'}
    ${'{ a: 1 }'}                          | ${'string'} | ${'Cannot convert a value of type `record` to `string`.'}
    ${'"ab"'}                              | ${'blob'}   | ${'Cannot convert a value of type `string` to `blob`.'}
  `('$from as @$type fails with: $message', ({ from, type, message }) => {
    const error = thrownBy(() => Coercion.coerce(value(from), sym(type)));

    expect(error).toBeInstanceOf(FabrivalRuntimeError);
    expect(error.message).toBe(message);
  });

  test('each side answers only for its own targets', () => {
    expect(new FabricString('a')['_model_op as'](sym('blob'))).toBeNull();
    expect(new FabricBlob(new Uint8Array([1]))['_model_op as'](sym('string')))
      .toBeNull();
    expect(new FabricRecord([])['_model_op as'](sym('string'))).toBeNull();
    expect(new FabricArray([])['_model_op as'](sym('int'))).toBeNull();
    expect(new FabricArray([])['_model_op as'](new FabricInt(1n))).toBeNull();
  });
});

describe('spreadArrayOf() and spreadRecordOf()', () => {
  test('an array, or a record, is itself', () => {
    const array  = value('[1]');
    const record = value('{ a: 1 }');

    expect(Coercion.spreadArrayOf(array)).toBe(array);
    expect(Coercion.spreadRecordOf(record)).toBe(record);
  });

  test('anything else converts, or fails to', () => {
    expectValue(Coercion.spreadArrayOf(value('"ab"')), '["a", "b"]');
    expectValue(
      Coercion.spreadRecordOf(value('[{ key: @a, value: 1 }]')), '{ a: 1 }');
    expect(() => Coercion.spreadArrayOf(value('1')))
      .toThrow('Cannot convert a value of type `int` to `array`.');
    expect(() => Coercion.spreadRecordOf(value('"x"')))
      .toThrow('Cannot convert a value of type `string` to `record`.');
  });
});

describe('array `concat` and record `overlay` take spreads', () => {
  test('`concat` converts a non-array argument, locating a failure at it', () => {
    const array = /** @type {FabricArray} */ (value('[0]'));

    expectValue(array._model_concat(value('"ab"'), value('#0x[07]')),
      '[0, "a", "b", 7]');

    const error = thrownBy(() => array._model_concat(value('[1]'), value('2')));

    expect(error.message)
      .toBe('Cannot convert a value of type `int` to `array`.');
    expect(error.arg).toStrictEqual({ method: 'concat', index: 2 });
  });

  test('`overlay` converts a non-record argument', () => {
    const record = /** @type {FabricRecord} */ (value('{ a: 1 }'));

    expectValue(record._model_overlay(value('[{ key: @b, value: 2 }]')),
      '{ a: 1, b: 2 }');
  });
});
