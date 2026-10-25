import {
  FabricArray, FabricBoolean, FabricBytes, FabricFloat, FabricInteger, FabricNull, FabricRecord, FabricString,
  FabricUndefined, Hole
} from '#x/data-model';
import { FabrivalSyntaxError } from '#x/error';
import { Stringifier } from '#x/output';
import { ValueParser } from '#x/parser';


const compact = (text) => Stringifier.stringify(ValueParser.parseOne(text), Stringifier.COMPACT);

describe('parseOne()', () => {
  test('rejects empty input', () => {
    expect(() => ValueParser.parseOne('')).toThrow(FabrivalSyntaxError);
    expect(() => ValueParser.parseOne('  // just a comment\n')).toThrow(FabrivalSyntaxError);
  });

  test('rejects more than one value', () => {
    expect(() => ValueParser.parseOne('1 2')).toThrow(FabrivalSyntaxError);
    expect(() => ValueParser.parseOne('[1][2]')).toThrow(FabrivalSyntaxError);
  });

  test('reports line and column', () => {
    try {
      ValueParser.parseOne('[\n  1,\n  @\n]');
      throw new Error('Should have thrown.');
    } catch (e) {
      expect(e).toBeInstanceOf(FabrivalSyntaxError);
      expect(e.line).toBe(3);
      expect(e.column).toBe(4);
    }
  });

  test('produces the expected representations', () => {
    const integer = ValueParser.parseOne('123');
    expect(integer).toBeInstanceOf(FabricInteger);
    expect(integer.value).toBe(123n);

    const float = ValueParser.parseOne('1.');
    expect(float).toBeInstanceOf(FabricFloat);
    expect(float.value).toBe(1);

    const string = ValueParser.parseOne('"x"');
    expect(string).toBeInstanceOf(FabricString);
    expect(string.value).toBe('x');

    expect(ValueParser.parseOne('true')).toBe(FabricBoolean.TRUE);
    expect(ValueParser.parseOne('false')).toBe(FabricBoolean.FALSE);
    expect(ValueParser.parseOne('undefined')).toBe(FabricUndefined.INSTANCE);
    expect(ValueParser.parseOne('null')).toBe(FabricNull.INSTANCE);

    const array = ValueParser.parseOne('[void, 1]');
    expect(array).toBeInstanceOf(FabricArray);
    expect(Object.isFrozen(array.elements)).toBe(true);
    expect(array.elements[0]).toBe(Hole.INSTANCE);
    expect(array.elements[1].value).toBe(1n);

    const record = ValueParser.parseOne('{ a: 1 }');
    expect(record).toBeInstanceOf(FabricRecord);
    expect(record.sortedKeys).toStrictEqual(['a']);

    const bytes = ValueParser.parseOne('(:0x0102:)');
    expect(bytes).toBeInstanceOf(FabricBytes);
    expect([...bytes.value]).toStrictEqual([1, 2]);
  });

  test('keeps `__proto__` as an ordinary record key', () => {
    const record = ValueParser.parseOne('{ "__proto__": 1, constructor: 2 }');
    expect(record.sortedKeys).toStrictEqual(['__proto__', 'constructor']);
    expect(compact('{ "__proto__": 1 }')).toBe('{"__proto__":1}');
  });

  test('keeps the last of duplicate record keys', () => {
    expect(compact('{ a: 1, b: 2, a: 3 }')).toBe('{a:3,b:2}');
  });

  test.each`
    text              | expected
    ${'0x1e5'}        | ${'485'}
    ${'1e5'}          | ${'100000.'}
    ${'1_.5'}         | ${'1.5'}
    ${'1e-_5'}        | ${'0.00001'}
    ${'-0b1010_1010'} | ${'-170'}
    ${'(: 0X AB :)'}  | ${'(:0xab:)'}
    ${'(: "0x": 1 :)'} | ${'(:"0x":1:)'}
  `('converts $text to $expected', ({ text, expected }) => {
    expect(compact(text)).toBe(expected);
  });

  test.each([
    ['truefalse'],
    ['true_'],
    ['1x'],
    ['-_1'],
    ['+nan'],
    ['@ florp'],
    ['[1,,2]'],
    ['"\\u{d800'],
    ['/* unterminated']
  ])('rejects %s', (text) => {
    expect(() => ValueParser.parseOne(text)).toThrow(FabrivalSyntaxError);
  });
});

describe('parseStream()', () => {
  test('yields zero values for whitespace-only input', () => {
    expect([...ValueParser.parseStream('')]).toStrictEqual([]);
    expect([...ValueParser.parseStream(' \n\t// comment\n')]).toStrictEqual([]);
  });

  test('yields values that need no delimiting', () => {
    const values = [...ValueParser.parseStream('[1][2]"x"true\n3 4')];
    expect(values.map((v) => Stringifier.stringify(v, Stringifier.COMPACT)))
      .toStrictEqual(['[1]', '[2]', '"x"', 'true', '3', '4']);
  });

  test('yields earlier values before throwing on a bad one', () => {
    const got = [];
    expect(() => {
      for (const v of ValueParser.parseStream('1 2 ] 3')) {
        got.push(v);
      }
    }).toThrow(FabrivalSyntaxError);
    expect(got.map((v) => v.value)).toStrictEqual([1n, 2n]);
  });
});
