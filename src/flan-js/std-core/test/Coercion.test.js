import { Fval1Parser } from '@this/codec-fval1';
import {
  BaseFabricValue, FabricArray, FabricBlob, FabricChar, FabricInt, FabricNull,
  FabricRecord, FabricString, FabricSymbol
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { StringUtil } from '@this/util';

import { Coercion } from '#p/Coercion';

const cls   = (t) => BaseFabricValue.typeClassOf(t);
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
  test('a value already of the class is itself', () => {
    const array = value('[1, 2]');

    expect(Coercion.coerce(array, cls('array'))).toBe(array);
  });

  test.each`
    from                      | type        | expected
    ${'"a😀b"'}               | ${'array'}  | ${'[#char("a"),#char("😀"),#char("b")]'}
    ${'""'}                   | ${'array'}  | ${'[]'}
    ${'#0x[01ff]'}            | ${'array'}  | ${'[1,255]'}
    ${'#0x[]'}                | ${'array'}  | ${'[]'}
    ${'{ b: 2, a: 1 }'}       | ${'array'}  | ${'[{key:@a,value:1},{key:@b,value:2}]'}
    ${'{}'}                   | ${'array'}  | ${'[]'}
    ${'[#char("a"), #char("😀")]'} | ${'string'} | ${'"a😀"'}
    ${'[]'}                   | ${'string'} | ${'""'}
    ${'[1, 255, 0]'}          | ${'blob'}   | ${'#0x[01ff00]'}
    ${'[]'}                   | ${'blob'}   | ${'#0x[]'}
    ${'[{ key: @a, value: [1] }, { value: 2, key: @b }]'} | ${'record'} | ${'{a:[1],b:2}'}
    ${'[]'}                   | ${'record'} | ${'{}'}
    ${'"foo"'}                | ${'symbol'} | ${'@foo'}
    ${'"a.b@1"'}              | ${'symbol'} | ${'@a.b@1'}
    ${'"a b"'}                | ${'symbol'} | ${'@"a b"'}
    ${'""'}                   | ${'symbol'} | ${'@""'}
    ${'"\\u{d83d}"'}          | ${'symbol'} | ${'@"\\u{d83d}"'}
    ${'@foo'}                 | ${'string'} | ${'"foo"'}
    ${'@a.b@1'}               | ${'string'} | ${'"a.b@1"'}
    ${'@"a b"'}               | ${'string'} | ${'"a b"'}
    ${'@""'}                  | ${'string'} | ${'""'}
    ${'@"\\u{de00}"'}         | ${'string'} | ${'"\\u{de00}"'}
  `('$from as the class of $type is $expected', ({ from, type, expected }) => {
    expectValue(Coercion.coerce(value(from), cls(type)), expected);
  });

  test('a lone surrogate is one code point, both ways', () => {
    const lone   = new FabricString('x\udc00y');
    const array  = /** @type {FabricArray} */ (
      Coercion.coerce(lone, cls('array')));
    const middle = /** @type {FabricChar} */ (array.getElseNull(1));

    expect(array.length).toBe(3);
    expect(middle.value).toBe(0xdc00);
    expect(/** @type {FabricString} */ (
      Coercion.coerce(array, cls('string'))).value).toBe('x\udc00y');
  });

  test('round trips', () => {
    for (const fval of ['"héllo 😀"', '#0x[00017f80ff]', '{ a: 1, "b c": [2] }']) {
      const original = value(fval);
      const array    = Coercion.coerce(original, cls('array'));
      const back     = Coercion.coerce(array, cls(original.typeName));

      expect(back.equals(original)).toBe(true);
    }
  });

  test.each`
    fval
    ${'"foo"'}
    ${'""'}
    ${'"a b"'}
    ${'"x\\u{dc00, d83d}"'}
    ${'@foo'}
    ${'@""'}
    ${'@"😀 \\u{d83d}"'}
  `('round trips between `string` and `symbol`: $fval', ({ fval }) => {
    const original = value(fval);
    const other    = (original.typeName === 'string') ? 'symbol' : 'string';
    const there    = Coercion.coerce(original, cls(other));
    const back     = Coercion.coerce(there, cls(original.typeName));

    expect(there.typeName).toBe(other);
    expect(back.equals(original)).toBe(true);
  });

  test('a string as a `symbol` is held to the bound on symbols, counted in code points', () => {
    const max     = FabricSymbol.MAX_LENGTH;
    const longest = '😀'.repeat(max);
    const symbol  = /** @type {FabricSymbol} */ (
      Coercion.coerce(new FabricString(longest), cls('symbol')));
    const error   = thrownBy(() => Coercion.coerce(
      new FabricString(`${longest}a`), cls('symbol')));

    expect(symbol.string).toBe(longest);
    expect(error).toBeInstanceOf(FlanRuntimeError);
    expect(error.problem?.name).toBe('SymbolTooLong');
    expect(error.message).toBe(
      '`symbol` too long: more than 1024 code points.');
  });

  test.each`
    from                                   | type        | message
    ${'["ab"]'}                            | ${'string'} | ${'Cannot convert a value of class `Array` to class `String`: element 0 is not a `char` (to join strings, use `"".concat(...array)`).'}
    ${'[#char("a"), 1]'}                   | ${'string'} | ${'Cannot convert a value of class `Array` to class `String`: element 1 is not a `char`.'}
    ${'[#char("a"), hole]'}                | ${'string'} | ${'Cannot convert a value of class `Array` to class `String`: element 1 is a hole.'}
    ${'[1, 256]'}                          | ${'blob'}   | ${'Cannot convert a value of class `Array` to class `Blob`: element 1 is not an `int` from 0 to 255.'}
    ${'[-1]'}                              | ${'blob'}   | ${'Cannot convert a value of class `Array` to class `Blob`: element 0 is not an `int` from 0 to 255.'}
    ${'[1.0]'}                              | ${'blob'}   | ${'Cannot convert a value of class `Array` to class `Blob`: element 0 is not an `int` from 0 to 255.'}
    ${'[hole * 2, 1]'}                     | ${'blob'}   | ${'Cannot convert a value of class `Array` to class `Blob`: element 0 is a hole.'}
    ${'[1]'}                               | ${'record'} | ${'Cannot convert a value of class `Array` to class `Record`: element 0 is not a `{ key, value }` record.'}
    ${'[{ key: @a }]'}                     | ${'record'} | ${'Cannot convert a value of class `Array` to class `Record`: element 0 is not a `{ key, value }` record.'}
    ${'[{ key: @a, value: 1, x: 2 }]'}     | ${'record'} | ${'Cannot convert a value of class `Array` to class `Record`: element 0 is not a `{ key, value }` record.'}
    ${'[{ k: @a, value: 1 }]'}             | ${'record'} | ${'Cannot convert a value of class `Array` to class `Record`: element 0 is not a `{ key, value }` record.'}
    ${'[{ key: "a", value: 1 }]'}          | ${'record'} | ${'Cannot convert a value of class `Array` to class `Record`: the `key` of element 0 is not a `symbol`.'}
    ${'[{ key: @a, value: 1 }, { key: @b, value: 2 }, { key: @a, value: 3 }]'} | ${'record'} | ${'Cannot convert a value of class `Array` to class `Record`: elements 0 and 2 have the same `key`.'}
    ${'5'}                                 | ${'array'}  | ${'Cannot convert a value of class `Int` to class `Array`.'}
    ${'{ a: 1 }'}                          | ${'string'} | ${'Cannot convert a value of class `Record` to class `String`.'}
    ${'"ab"'}                              | ${'blob'}   | ${'Cannot convert a value of class `String` to class `Blob`.'}
    ${'5'}                                 | ${'symbol'} | ${'Cannot convert a value of class `Int` to class `Symbol`.'}
    ${'["a"]'}                             | ${'symbol'} | ${'Cannot convert a value of class `Array` to class `Symbol`.'}
    ${'@ab'}                               | ${'array'}  | ${'Cannot convert a value of class `Symbol` to class `Array`.'}
  `('$from as the class of $type fails with: $message', ({ from, type, message }) => {
    const error = thrownBy(() => Coercion.coerce(value(from), cls(type)));

    expect(error).toBeInstanceOf(FlanRuntimeError);
    expect(error.message).toBe(message);
  });

  test('an array as a `string` is held to the bound on strings, counted in UTF-16 code units', () => {
    StringUtil._testing_withMaxLength(4, () => {
      expect(/** @type {FabricString} */ (Coercion.coerce(
        value('[#char("a"), #char("b"), #char("😀")]'), cls('string'))).value).toBe('ab😀');

      const three = '#char("a"), #char("b"), #char("c")';

      for (const text of [
        `[${three}, #char("d"), #char("e")]`, `[${three}, #char("😀")]`
      ]) {
        const error = thrownBy(() => Coercion.coerce(value(text), cls('string')));

        expect(error).toBeInstanceOf(FlanRuntimeError);
        expect(error.problem?.name).toBe('TextTooLong');
        expect(error.message).toBe(
          'Text too long: more than 4 UTF-16 code units.');
      }
    });
  });

  test('each side converts only to its own targets', () => {
    expect(new FabricString('a')['_model_op as'](cls('blob'))).toBeNull();
    expect(sym('a')['_model_op as'](cls('array'))).toBeNull();
    expect(new FabricBlob(new Uint8Array([1]))['_model_op as'](cls('string')))
      .toBeNull();
    expect(new FabricRecord([])['_model_op as'](cls('string'))).toBeNull();
    expect(new FabricArray([])['_model_op as'](cls('int'))).toBeNull();
  });

  test('a side which is asked for what is not a class is an error', () => {
    const values = [
      new FabricString('a'), sym('a'), new FabricBlob(new Uint8Array([1])),
      new FabricRecord([]), new FabricArray([]), new FabricInt(1n),
      FabricNull.INSTANCE
    ];

    for (const from of values) {
      for (const target of [sym('string'), new FabricInt(1n)]) {
        expect(() => from['_model_op as'](target)).toThrow(
          'Argument 1 of `."op as"()` must be a `Class`; got a value of class'
          + ` \`${target.className}\`.`);
      }
    }
  });
});

describe('array `concat` and record `overlay` do not convert', () => {
  test('`concat` takes arrays only', () => {
    const array = /** @type {FabricArray} */ (value('[0]'));

    expectValue(array._model_concat([value('[1]')]), '[0, 1]');
    expect(() => array._model_concat([value('"ab"')]))
      .toThrow('Argument 1 of `.concat()` must be an `Array`; got a value of '
        + 'class `String`.');
  });

  test('`overlay` takes records only', () => {
    const record = /** @type {FabricRecord} */ (value('{ a: 1 }'));

    expectValue(record._model_overlay([value('{ b: 2 }')]), '{ a: 1, b: 2 }');
    expect(() => record._model_overlay([value('[{ key: @b, value: 2 }]')]))
      .toThrow('Argument 1 of `.overlay()` must be a `Record`; got a value of '
        + 'class `Array`.');
  });
});
