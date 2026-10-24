import { FabricSyntaxError } from '#x/FabricSyntaxError';
import { Hole } from '#x/Hole';
import { Stringifier } from '#x/Stringifier';
import { ValueParser } from '#x/ValueParser';


const compact = (text) => Stringifier.stringify(ValueParser.parseOne(text), Stringifier.COMPACT);

describe('parseOne()', () => {
  test('rejects empty input', () => {
    expect(() => ValueParser.parseOne('')).toThrow(FabricSyntaxError);
    expect(() => ValueParser.parseOne('  // just a comment\n')).toThrow(FabricSyntaxError);
  });

  test('rejects more than one value', () => {
    expect(() => ValueParser.parseOne('1 2')).toThrow(FabricSyntaxError);
    expect(() => ValueParser.parseOne('[1][2]')).toThrow(FabricSyntaxError);
  });

  test('reports line and column', () => {
    try {
      ValueParser.parseOne('[\n  1,\n  @\n]');
      throw new Error('Should have thrown.');
    } catch (e) {
      expect(e).toBeInstanceOf(FabricSyntaxError);
      expect(e.line).toBe(3);
      expect(e.column).toBe(4);
    }
  });

  test('produces the expected representations', () => {
    expect(ValueParser.parseOne('123')).toBe(123n);
    expect(ValueParser.parseOne('1.')).toBe(1);
    expect(ValueParser.parseOne('"x"')).toBe('x');
    expect(ValueParser.parseOne('undefined')).toBeUndefined();
    expect(ValueParser.parseOne('null')).toBeNull();

    const array = ValueParser.parseOne('[void, 1]');
    expect(Object.isFrozen(array)).toBe(true);
    expect(array[0]).toBe(Hole.INSTANCE);
    expect(array[1]).toBe(1n);

    const record = ValueParser.parseOne('{ a: 1 }');
    expect(Object.isFrozen(record)).toBe(true);
    expect(Object.getPrototypeOf(record)).toBeNull();

    expect(ValueParser.parseOne('(:0x0102:)')).toBeInstanceOf(Uint8Array);
  });

  test('keeps `__proto__` as an ordinary record key', () => {
    const record = ValueParser.parseOne('{ "__proto__": 1, constructor: 2 }');
    expect(Object.getPrototypeOf(record)).toBeNull();
    expect(Object.keys(record).sort()).toStrictEqual(['__proto__', 'constructor']);
    expect(compact('{ "__proto__": 1 }')).toBe('{"__proto__":1}');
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
    expect(() => ValueParser.parseOne(text)).toThrow(FabricSyntaxError);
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
    }).toThrow(FabricSyntaxError);
    expect(got).toStrictEqual([1n, 2n]);
  });
});
