import { Stringifier } from '@this/codec-fval1';
import {
  BaseFabricValue, FabricArray, FabricBoolean, FabricBytes, FabricFloat,
  FabricInteger, FabricNull, FabricRecord, FabricString, FabricUndefined, Hole
} from '@this/data-model';
import { FabrivalSyntaxError } from '@this/error';
import { ValueParser } from '@this/parser';

const compact = (text) =>
  Stringifier.stringify(ValueParser.parseOne(text), Stringifier.COMPACT);

describe('non-graphic unexpected characters', () => {
  test('are shown as escapes in the message', () => {
    expect(() => ValueParser.parseOne('\ufeff1'))
      .toThrow('1:1: Unexpected character: `\\u{feff}`.');
    expect(() => ValueParser.parseOne('\u20281'))
      .toThrow('1:1: Unexpected character: `\\u{2028}`.');
    expect(() => ValueParser.parseOne('~'))
      .toThrow('1:1: Unexpected character: `~`.');
  });
});

describe('parseOne()', () => {
  test('rejects empty input', () => {
    expect(() => ValueParser.parseOne('')).toThrow(FabrivalSyntaxError);
    expect(() => ValueParser.parseOne('  // just a comment\n')).toThrow(FabrivalSyntaxError);
  });

  test('accepts the format prefix `fval1:` before a top-level value', () => {
    expect(compact('fval1: [1, 2]')).toBe('[1,2]');
    expect(compact('fval1:1')).toBe('1');
    expect(compact('fval1: // comment\n "x"')).toBe('"x"');
    expect([...ValueParser.parseStream('fval1:1 fval1: 2 3')].length).toBe(3);
  });

  test('rejects any other format prefix, and a prefix with no value', () => {
    expect(() => ValueParser.parseOne('fval2: 1'))
      .toThrow('1:1: Unknown format prefix `fval2:`.');
    expect(() => ValueParser.parseOne('fval:[1]'))
      .toThrow('1:1: Unknown format prefix `fval:`.');
    expect(() => ValueParser.parseOne('fval1:'))
      .toThrow('Expected a value; found none.');
    expect(() => [...ValueParser.parseStream('1 fval1:')])
      .toThrow('Expected a value; found none.');
    expect(() => ValueParser.parseOne('[fval1: 1]'))
      .toThrow(FabrivalSyntaxError);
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

    const bytes = ValueParser.parseOne('[#0x 0102#]');
    expect(bytes).toBeInstanceOf(FabricBytes);
    expect([...bytes.value]).toStrictEqual([1, 2]);
  });

  test('keeps `__proto__` as an ordinary record key', () => {
    const record = ValueParser.parseOne('{ "__proto__": 1, constructor: 2 }');
    expect(record.sortedKeys).toStrictEqual(['__proto__', 'constructor']);
    expect(compact('{ "__proto__": 1 }')).toBe('{"__proto__":1}');
  });

  test('reads a quoted tag as its string, and an unquoted one beyond the tag syntax', () => {
    const tagOf = (text) => ValueParser.parseOne(text).tag;

    expect(tagOf('[: "0x": 1 :]')).toBe('0x');
    expect(tagOf('[: "Odd Tag": 1 :]')).toBe('Odd Tag');
    expect(tagOf('[: core.Globals: 1 :]')).toBe('core.Globals');
    expect(tagOf('[: Abc@0: 1 :]')).toBe('Abc@0');
    expect(tagOf('[# "x-y": AA #]')).toBe('x-y');
    expect(tagOf('[# a.b: AA #]')).toBe('a.b');
    expect(tagOf(`[: ${'x'.repeat(300)}: 1 :]`)).toBe('x'.repeat(300));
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
    ${'[# 0X AB #]'}  | ${'[#0x ab#]'}
    ${'[# a@1: AA #]'} | ${'[#a@1:AA#]'}
    ${'[# a.b@2: AA #]'} | ${'[#a.b@2:AA#]'}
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
    ['/* unterminated'],
    ['[: Abc :]'],
    ['[: Abc @ 2: 1 :]'],
    ['{ a @ 1: 2 }'],
    ['( : X: 1 :]'],
    ['[# x: AA = #]']
  ])('rejects %s', (text) => {
    expect(() => ValueParser.parseOne(text)).toThrow(FabrivalSyntaxError);
  });

  test.each`
    text                        | message
    ${'[: Abc :]'}              | ${'1:8: Unexpected token `:]`; expected `:`.'}
    ${'[: Abc: :]'}             | ${'1:9: Unexpected token `:]`; expected a value.'}
    ${'[1,]'}                   | ${'1:4: Unexpected token `]`; expected a value.'}
    ${'[1 2]'}                  | ${'1:4: Unexpected token `2`; expected `,` or `]`.'}
    ${'{01: 1}'}                | ${'1:2: Invalid record key: `01`.'}
    ${'{a@1: 1}'}               | ${'1:2: Invalid record key: `a@1`.'}
    ${'[: 1abc: 1 :]'}          | ${'1:4: Invalid tag: `1abc`.'}
    ${'[# a@01: AA #]'}         | ${'1:4: Invalid tag version: `a@01`.'}
    ${'[# a.1: AA #]'}          | ${'1:4: Invalid tag: `a.1`.'}
    ${'[void * 02]'}            | ${'1:9: Invalid number: `02`.'}
    ${'[#0x "x" #]'}            | ${'1:6: Unexpected token `"x"`; expected hex digits or `#]`.'}
    ${'[# x: "AA" #]'}          | ${'1:7: Unexpected token `"AA"`; expected base64 digits or `#]`.'}
    ${'[# 0102 #]'}             | ${'1:4: Unexpected token `0102`; expected a base marker (`0x` or `base64`) or a tag.'}
    ${'[# #]'}                  | ${'1:4: Unexpected token `#]`; expected a base marker (`0x` or `base64`) or a tag.'}
    ${'[# 0x 123 #]'}           | ${'1:7: Odd number of hex digits: `123`.'}
    ${'[# 0x 1 23 #]'}          | ${'1:7: Odd number of hex digits: `123`.'}
    ${'[# base64 AB #]'}        | ${'1:11: Invalid base64 payload: Non-canonical base64url: leftover bits are not zero.'}
    ${'[# base64 A #]'}         | ${'1:11: Invalid base64 payload: Invalid base64url length.'}
    ${'[# x: 0x #]'}            | ${'1:10: Hash payload must be non-empty.'}
    ${'[# x: base64 #]'}        | ${'1:14: Hash payload must be non-empty.'}
    ${'[: 0x 0102 :]'}          | ${'1:4: Invalid tag: `0x`.'}
    ${'[#0x0102#]'}             | ${'1:5: Base marker `0x` must be followed by whitespace.'}
    ${'[#base64AQID#]'}         | ${'1:13: Unexpected token `#]`; expected `:`.'}
    ${'[#fid1:0x0102#]'}        | ${'1:10: Base marker `0x` must be followed by whitespace.'}
    ${'[# x: _ #]'}             | ${'1:7: Invalid base64 payload: Invalid base64url length.'}
    ${'[# x: AA= #]'}           | ${'1:7: Invalid base64 payload: Padding is not allowed.'}
    ${'[# x: AA==+ #]'}          | ${'1:7: Invalid base64 payload: `+` is a standard base64 character; base64url uses `-` and `_`.'}
    ${'[# x: AA+/ #]'}           | ${'1:7: Invalid base64 payload: `+` is a standard base64 character; base64url uses `-` and `_`.'}
    ${'[# x: A/B= #]'}           | ${'1:7: Invalid base64 payload: `/` is a standard base64 character; base64url uses `-` and `_`.'}
    ${'[# x: AB #]'}             | ${'1:7: Invalid base64 payload: Non-canonical base64url: leftover bits are not zero.'}
    ${'= 1'}                     | ${'1:1: Unexpected character: `=`.'}
    ${':]'}                      | ${'1:1: Unexpected token `:]`; expected a value.'}
    ${'[: /epochNsec: 1.5 :]'}   | ${'1:16: Bad payload for `epochNsec`: expected a value of type `integer`; got `float`.'}
    ${'[: /"": 1 :]'}           | ${'1:4: Not a primitive type name: ``.'}
    ${'[: /"Integer": 1 :]'}    | ${'1:4: Not a primitive type name: `Integer`.'}
    ${'[: / epochDay: 1 :]'}    | ${'1:4: Unexpected character: `/`.'}
    ${'[: /epochDay@1: 1 :]'}   | ${'1:4: Not a primitive type name: `epochDay@1`.'}
    ${'[= epochDay: 1 =]'}      | ${'1:2: Unexpected character: `=`.'}
    ${'/epochDay: 1'}           | ${'1:1: Unexpected token `/epochDay`; expected a value.'}
    ${'1 /'}                    | ${'1:3: Unexpected character: `/`.'}
  `('reports $message for $text', ({ text, message }) => {
    expect(() => ValueParser.parseOne(text)).toThrow(message);
  });

  test('accepts the forms the tokenizer must keep whole', () => {
    expect(compact('[: Abc@2: 1 :]')).toBe('[:Abc@2:1:]');
    expect(compact('[#0x 0102#]')).toBe('[#0x 0102#]');
    expect(compact('[# x: 0x 01  #]')).toBe('[#x:AQ#]');
    expect(compact('[# x: -w #]')).toBe('[#x:-w#]');
    expect(compact('[# x: _w #]')).toBe('[#x:_w#]');
  });
});

describe('primitive form, over the type registry', () => {
  // A payload sample per type with the form; the registry drives the loop, so
  // a newly registered type without a sample here fails the test.
  const SAMPLES = {
    boolean:      'true',
    bytes:        '[#0x 01#]',
    durationDay:  '3',
    durationNsec: '4',
    epochDay:     '5',
    epochNsec:    '6',
    float:        '2.5',
    hash:         '[# fid1: AQID #]',
    integer:      '7',
    keyPair:      '{ algorithm: "x", publicKey: [#0x#], privateKey: [#0x#] }',
    null:         'null',
    regExp:       '{ source: "a", flags: "", flavor: "es2025" }',
    string:       '"s"',
    symbol:       '@s',
    unavailable:  '{ reason: "pending" }',
    undefined:    'undefined'
  };

  test('parses every type that has the form, and rejects every one that lacks it', () => {
    for (const typeName of BaseFabricValue.typeNames) {
      const text = `[: /${typeName}: ${SAMPLES[typeName] ?? '1'} :]`;

      if (BaseFabricValue.hasPrimitiveForm(typeName)) {
        expect(SAMPLES).toHaveProperty(typeName);
        const value = ValueParser.parseOne(text);
        expect(value.typeName).toBe(typeName);
        expect(value)
          .toBeInstanceOf(BaseFabricValue.classForTypeName(typeName));
      } else {
        expect(() => ValueParser.parseOne(text))
          .toThrow(`Not a primitive type name: \`${typeName}\`.`);
      }
    }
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

describe('control characters in strings', () => {
  test.each`
    text                 | message
    ${'"a\x01b"'}        | ${'1:3: Unescaped control character `\\u{1}` in string.'}
    ${'"\x7f"'}          | ${'1:2: Unescaped control character `\\u{7f}` in string.'}
    ${'"ab\x00"'}        | ${'1:4: Unescaped control character `\\u{0}` in string.'}
    ${'[1,\n "x\x1fy"]'} | ${'2:4: Unescaped control character `\\u{1f}` in string.'}
  `('rejects a raw control character: $message', ({ text, message }) => {
    expect(() => ValueParser.parseOne(text)).toThrow(FabrivalSyntaxError);
    expect(() => ValueParser.parseOne(text)).toThrow(message);
  });

  test.each`
    text            | expected
    ${'"a\tb"'}     | ${'"a\\tb"'}
    ${'"a\nb"'}     | ${'"a\\nb"'}
    ${'"a\rb"'}     | ${'"a\\rb"'}
    ${'"a\\u{1}b"'} | ${'"a\\u{1}b"'}
  `('accepts raw tab, newline, and carriage return, and escapes: $expected', ({ text, expected }) => {
    expect(compact(text)).toBe(expected);
  });
});
