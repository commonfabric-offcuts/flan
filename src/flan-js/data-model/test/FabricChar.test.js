import {
  FabricChar, FabricClass, FabricFloat, FabricInt, FabricString, FabricSymbol
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';

const char    = (value) => new FabricChar(value);
const int     = (value) => new FabricInt(BigInt(value));
const str     = (text) => new FabricString(text);
const sym     = (string) => new FabricSymbol(string);
const classOf = (name) => FabricClass.typeClassForNameElseNull(name);

/**
 * Converts a value as `as` does, by the value's own side.
 *
 * @param {*} value The value.
 * @param {string} name The name of the class to convert to.
 * @returns {*} The result, or `null` for no answer.
 */
const as = (value, name) => value['_model_op as'](classOf(name));

describe('FabricChar', () => {
  test('holds its code point, and is frozen', () => {
    const c = char(0x61);

    expect(c.typeName).toBe('char');
    expect(c.className).toBe('Char');
    expect(c.value).toBe(0x61);
    expect(c.text).toBe('a');
    expect(FabricChar.IS_CONTAINER).toBe(false);
    expect(Object.isFrozen(c)).toBe(true);
  });

  test.each`
    value       | text
    ${0}        | ${'\0'}
    ${0xd83d}   | ${'\ud83d'}
    ${0xde00}   | ${'\ude00'}
    ${0xffff}   | ${'\uffff'}
    ${0x1f600}  | ${'\u{1f600}'}
    ${0x10ffff} | ${'\u{10ffff}'}
  `('takes the code point $value', ({ value, text }) => {
    expect(char(value).text).toBe(text);
    expect(FabricChar.fromTextElseNull(text)?.value).toBe(value);
    expect(FabricChar.fromIntElseNull(BigInt(value))?.value).toBe(value);
  });

  test.each([-1, 0x110000, 1.5, NaN, 97n, 'a', null])(
    'throws an argument error for what is not a code point: %s', (value) => {
      expect(() => new FabricChar(/** @type {*} */ (value)))
        .toThrow(FlanArgError);
    });

  test.each([
    ['', 'nothing'], ['ab', 'two'], ['\u{1f600}a', 'a pair and one more'],
    ['\ud83d\uffff\ude00', 'a split pair, in its form with a mark'],
    ['\ud83d\ud83d', 'two halves']
  ])('gives `null` for the text %j, which is %s', (text) => {
    expect(FabricChar.fromTextElseNull(text)).toBeNull();
  });

  test('gives `null` for a number which is out of range', () => {
    expect(FabricChar.fromIntElseNull(-1n)).toBeNull();
    expect(FabricChar.fromIntElseNull(0x110000n)).toBeNull();
    expect(FabricChar.fromIntElseNull(2n ** 100n)).toBeNull();
  });

  test('is equal to the same code point alone, and is ordered by it', () => {
    expect(char(97).equals(char(97))).toBe(true);
    expect(char(97).equals(char(98))).toBe(false);
    expect(char(97).equals(str('a'))).toBe(false);
    expect(char(97).equals(int(97))).toBe(false);
    expect(char(0xffff).compare(char(0x10000))).toBe(-1);
    expect(char(98).compareIntraType(char(97))).toBe(1);
    expect(() => char(97).equalsIntraType(str('a'))).toThrow(FlanRuntimeError);
  });

  describe('`+` and `-`', () => {
    const add = (a, b) => a['_model_op +'](b);
    const sub = (a, b) => a['_model_op -'](b);

    test('move by an `int`, and give the distance of two', () => {
      expect(add(char(97), int(2))).toStrictEqual(char(99));
      expect(add(char(97), int(2)).value).toBe(99);
      expect(sub(char(97), int(97)).value).toBe(0);
      expect(sub(char(97), int(-1)).value).toBe(98);
      expect(sub(char(97), char(99)).value).toBe(-2n);
      expect(sub(char(97), char(99))).toBeInstanceOf(FabricInt);
    });

    test('throw for a result which is not a code point', () => {
      expect(() => add(char(0x10ffff), int(1)))
        .toThrow('Code point out of range: `1114112`.');
      expect(() => sub(char(0), int(1)))
        .toThrow('Code point out of range: `-1`.');
    });

    test('throw for a result which is too large for an `int`', () => {
      FabricInt._testing_withMaxBits(64, () => {
        const max = int((2n ** 64n) - 1n);

        expect(() => add(char(0), max)).toThrow('Code point out of range:');
        expect(() => add(char(97), max))
          .toThrow('`int` too large: more than 64 bits.');
      });
    });

    test('throw for a value of any other class', () => {
      expect(() => add(char(97), char(1))).toThrow(
        'Cannot add a value of class `Char` and one of class `Char`.');
      expect(() => add(char(97), new FabricFloat(1))).toThrow(
        'Cannot add a value of class `Char` and one of class `Float`.');
      expect(() => sub(char(97), str('a'))).toThrow(
        'Cannot subtract a value of class `Char` and one of class `String`.');
      expect(() => int(1)['_model_op +'](char(97))).toThrow(
        'Cannot add a value of class `Int` and one of class `Char`.');
    });
  });

  describe('`as`', () => {
    test('converts to an `int`, a `string`, and a `symbol`, and back', () => {
      for (const value of [0, 97, 0xd83d, 0xffff, 0x1f600, 0x10ffff]) {
        const c = char(value);

        expect(as(c, 'Int').value).toBe(BigInt(value));
        expect(as(c, 'String').text).toBe(c.text);
        expect(as(c, 'Symbol').string).toBe(c.text);

        for (const name of ['Int', 'String', 'Symbol']) {
          expect(as(as(c, name), 'Char').equals(c)).toBe(true);
        }
      }
    });

    test('gives no answer for any other class', () => {
      for (const name of ['Float', 'Array', 'Blob', 'Boolean']) {
        expect(as(char(97), name)).toBeNull();
      }
    });

    test('throws for what is not one code point', () => {
      expect(() => as(int(-1), 'Char')).toThrow('Cannot convert a value of'
        + ' class `Int` to class `Char`: `-1` is not a code point.');
      expect(() => as(str('ab'), 'Char')).toThrow('Cannot convert a value of'
        + ' class `String` to class `Char`: it is 2 code points, not one.');
      expect(() => as(sym(''), 'Char')).toThrow('Cannot convert a value of'
        + ' class `Symbol` to class `Char`: it is 0 code points, not one.');
      expect(() => as(str('\u{1f600}\ud83d'), 'Char')).toThrow('Cannot convert a'
        + ' value of class `String` to class `Char`: it is 2 code points, not one.');
    });
  });
});
