import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import {
  BaseFabricValue, FabricArray, FabricBoolean, FabricBytes, FabricFloat,
  FabricHash, FabricInstance, FabricInteger, FabricNull, FabricRecord,
  FabricString, FabricSymbol, FabricUndefined
} from '@this/data-model';
import { FabrivalInternalError, FabrivalSyntaxError } from '@this/error';
import { BaseValueParser } from '@this/parser';
import { FormatLimits } from '@this/util';

const compact = (text) =>
  Fval1Stringifier.stringify(
    Fval1Parser.parseOne(text), Fval1Stringifier.COMPACT);

/**
 * Makes a chunk source delivering each of some lines as its own chunk, as a
 * producer writing a line at a time does, and counting the chunks pulled
 * from it so far.
 *
 * @param {Array<string>} lines The lines.
 * @returns {{ chunks: Iterator<string>, pulled: () => number }} The source:
 *   its chunks, and a function telling how many of them have been pulled.
 */
function lineSource(lines) {
  let pulled = 0;

  const chunks = (function* chunksOf() {
    for (const line of lines) {
      pulled++;
      yield line;
    }
  })();

  return { chunks, pulled: () => pulled };
}

describe('non-graphic unexpected characters', () => {
  test('are shown as escapes in the message', () => {
    expect(() => Fval1Parser.parseOne('\ufeff1'))
      .toThrow('1:1: Unexpected character: `\\u{feff}`.');
    expect(() => Fval1Parser.parseOne('\u20281'))
      .toThrow('1:1: Unexpected character: `\\u{2028}`.');
    expect(() => Fval1Parser.parseOne('~'))
      .toThrow('1:1: Unexpected character: `~`.');
  });
});

describe('parseOne()', () => {
  test('throws a syntax error for empty input', () => {
    expect(() => Fval1Parser.parseOne('')).toThrow(FabrivalSyntaxError);
    expect(() => Fval1Parser.parseOne('  // just a comment\n')).toThrow(FabrivalSyntaxError);
  });

  test('accepts the format prefix `fval1:` before a top-level value', () => {
    expect(compact('fval1: [1, 2]')).toBe('[1,2]');
    expect(compact('fval1:1')).toBe('1');
    expect(compact('fval1: // comment\n "x"')).toBe('"x"');
    expect([...Fval1Parser.parseStream('fval1:1 fval1: 2 3')].length).toBe(3);
  });

  test('throws a syntax error for any other format prefix, and a prefix with no value', () => {
    expect(() => Fval1Parser.parseOne('fval2: 1'))
      .toThrow('1:1: Unknown format prefix `fval2:`.');
    expect(() => Fval1Parser.parseOne('fval:[1]'))
      .toThrow('1:1: Unknown format prefix `fval:`.');
    expect(() => Fval1Parser.parseOne('fval1:'))
      .toThrow('Expected a value; found none.');
    expect(() => [...Fval1Parser.parseStream('1 fval1:')])
      .toThrow('Expected a value; found none.');
    expect(() => Fval1Parser.parseOne('[fval1: 1]'))
      .toThrow(FabrivalSyntaxError);
  });

  test('throws a syntax error for more than one value', () => {
    expect(() => Fval1Parser.parseOne('1 2')).toThrow(FabrivalSyntaxError);
    expect(() => Fval1Parser.parseOne('[1][2]')).toThrow(FabrivalSyntaxError);
  });

  test('reports line and column', () => {
    try {
      Fval1Parser.parseOne('[\n  1,\n  @\n]');
      throw new Error('Should have thrown.');
    } catch (e) {
      expect(e).toBeInstanceOf(FabrivalSyntaxError);
      expect(e.line).toBe(3);
      expect(e.column).toBe(4);
    }
  });

  test('produces the expected representations', () => {
    const integer = Fval1Parser.parseOne('123');
    expect(integer).toBeInstanceOf(FabricInteger);
    expect(integer.value).toBe(123n);

    const float = Fval1Parser.parseOne('1.');
    expect(float).toBeInstanceOf(FabricFloat);
    expect(float.value).toBe(1);

    const string = Fval1Parser.parseOne('"x"');
    expect(string).toBeInstanceOf(FabricString);
    expect(string.value).toBe('x');

    expect(Fval1Parser.parseOne('true')).toBe(FabricBoolean.TRUE);
    expect(Fval1Parser.parseOne('false')).toBe(FabricBoolean.FALSE);
    expect(Fval1Parser.parseOne('undefined')).toBe(FabricUndefined.INSTANCE);
    expect(Fval1Parser.parseOne('null')).toBe(FabricNull.INSTANCE);

    const array = Fval1Parser.parseOne('[void, 1]');
    expect(array).toBeInstanceOf(FabricArray);
    expect(array.length).toBe(2);
    expect(array.getOrNull(0)).toBeNull();
    expect(array.getOrNull(1).value).toBe(1n);

    const record = Fval1Parser.parseOne('{ a: 1 }');
    expect(record).toBeInstanceOf(FabricRecord);
    expect(record.sortedKeys).toStrictEqual(['a']);

    const bytes = Fval1Parser.parseOne('#0x[0102]');
    expect(bytes).toBeInstanceOf(FabricBytes);
    expect([...bytes.value]).toStrictEqual([1, 2]);
  });

  test('keeps `__proto__` as an ordinary record key', () => {
    const record = Fval1Parser.parseOne('{ "__proto__": 1, constructor: 2 }');
    expect(record.sortedKeys).toStrictEqual(['__proto__', 'constructor']);
    expect(compact('{ "__proto__": 1 }')).toBe('{"__proto__":1}');
  });

  test('reads a tag in its syntax as the symbol of itself', () => {
    const tagOf = (text) => Fval1Parser.parseOne(text).tag.string;

    expect(Fval1Parser.parseOne('#Abc@1(1)').tag.typeName).toBe('symbol');
    expect(Fval1Parser.parseOne('#0b64 [fid1: AA]').tag.typeName).toBe('symbol');
    expect(tagOf('#Abc@1(1)')).toBe('Abc@1');
    expect(tagOf('#quote@1(1)')).toBe('quote@1');
    expect(tagOf('#a.b.Widget@2(1)')).toBe('a.b.Widget@2');
    expect(tagOf('#0b64 [fid1: AA]')).toBe('fid1');
    expect(tagOf('#0b64 [a.b@1: AA]')).toBe('a.b@1');
    expect(tagOf(`#${'x'.repeat(100)}@1(1)`))
      .toBe(`${'x'.repeat(100)}@1`);
  });

  test.each`
    text                         | message
    ${'#"0x"(1)'}                | ${'1:2: Instance tag `"0x"` is outside the FVAL1 type tag syntax.'}
    ${'#"Abc"(1)'}               | ${'1:2: Instance tag `"Abc"` is outside the FVAL1 type tag syntax.'}
    ${'#"Odd Tag"(1)'}           | ${'1:2: Instance tag `"Odd Tag"` is outside the FVAL1 type tag syntax.'}
    ${'#""(1)'}                  | ${'1:2: Instance tag `""` is outside the FVAL1 type tag syntax.'}
    ${'#core.Globals(1)'}        | ${'1:2: Instance tag `core.Globals` is outside the FVAL1 type tag syntax.'}
    ${'#Abc(1)'}                 | ${'1:2: Instance tag `Abc` is outside the FVAL1 type tag syntax.'}
    ${'#widget(1)'}              | ${'1:2: Instance tag `widget` is outside the FVAL1 type tag syntax.'}
    ${'#fid1(1)'}                | ${'1:2: Instance tag `fid1` is outside the FVAL1 type tag syntax.'}
    ${'#0b64 ["x-y": AA]'}       | ${'1:8: Hash tag `"x-y"` is outside the FVAL1 tag syntax.'}
    ${'#0b64 ["fid1": AA]'}      | ${'1:8: Hash tag `"fid1"` is outside the FVAL1 tag syntax.'}
    ${'#0x ["fid1": 01]'}        | ${'1:6: Hash tag `"fid1"` is outside the FVAL1 tag syntax.'}
    ${'#0b64 [a.b: AA]'}         | ${'1:8: Hash tag `a.b` is outside the FVAL1 tag syntax.'}
    ${'[#x.y(1)]'}               | ${'1:3: Instance tag `x.y` is outside the FVAL1 type tag syntax.'}
  `('throws a syntax error for $text, a tag outside its FVAL1 syntax', ({ text, message }) => {
    expect(() => Fval1Parser.parseOne(text)).toThrow(message);
    expect(() => Fval1Parser.parseOne(text)).toThrow(FabrivalSyntaxError);
  });

  test.each`
    text                                 | message
    ${'{ a: 1, a: 2 }'}                  | ${'1:9: Duplicate key: `a`.'}
    ${'{ a: 1, b: 2, "a": 3 }'}          | ${'1:15: Duplicate key: `a`.'}
    ${'{ 10: 1, "10": 2 }'}              | ${'1:10: Duplicate key: `10`.'}
    ${'{ a: 1, a: 2, a: 3 }'}            | ${'1:9: Duplicate key: `a`.'}
    ${'{ "x\\ny": 1, "x\\ny": 2 }'}      | ${'1:14: Duplicate key: `x\\ny`.'}
    ${'[{ a: 1 },\n { b: 1, b: 2 }]'}    | ${'2:10: Duplicate key: `b`.'}
    ${'{ a: 1, a: { b: 1, b: 2 } }'}     | ${'1:20: Duplicate key: `b`.'}
    ${'{ a: 1, a: 2, b: }'}              | ${'1:18: Unexpected token `}`; expected a value.'}
  `('throws a syntax error for a duplicate record key, checked at the `}`: $text', ({ text, message }) => {
    expect(() => Fval1Parser.parseOne(text)).toThrow(message);
    expect(() => Fval1Parser.parseOne(text)).toThrow(FabrivalSyntaxError);
  });

  test.each`
    text                                                | expected
    ${'{ Tag@1: 1 }'}                                   | ${'{Tag@1:1}'}
    ${'{ com.example.Thing@2: 2 }'}                     | ${'{com.example.Thing@2:2}'}
    ${'{ Tag@1: 1, com.example.Thing@2: 2, a: 3, 10: 4 }'} | ${'{10:4,Tag@1:1,a:3,com.example.Thing@2:2}'}
    ${'{ "Tag@1": 1, "a.b@1": 2, "a.b": 3 }'}           | ${'{Tag@1:1,"a.b":3,a.b@1:2}'}
    ${'{ a.b@1: { c.d@2: [{ e@3: 1 }] } }'}             | ${'{a.b@1:{c.d@2:[{e@3:1}]}}'}
    ${'#T@1{ a.b@1: 1 }'}                               | ${'#T@1{a.b@1:1}'}
    ${'##regExp{ source: "x", flags: "", flavor: "ecma" }'} | ${'##regExp{flags:"",flavor:"ecma",source:"x"}'}
    ${'{ /* c */ a.b@1 /* c */ : 1 }'}                  | ${'{a.b@1:1}'}
    ${'{ true: 1, null@1: 2, void: 3 }'}                | ${'{null@1:2,true:1,void:3}'}
  `('reads and writes a key in the tag syntax unquoted: $text', ({ text, expected }) => {
    expect(compact(text)).toBe(expected);
    expect(compact(expected)).toBe(expected);
  });

  test('reads a key in the tag syntax from text delivered one character at a time', () => {
    const text   = '{ a.b@1: 1,\n  c.Tag@22: { x@3: 2 } }';
    const record = Fval1Parser.parseOne(text.split('')[Symbol.iterator]());

    expect(Fval1Stringifier.stringify(record, Fval1Stringifier.COMPACT))
      .toBe('{a.b@1:1,c.Tag@22:{x@3:2}}');
    expect(() => Fval1Parser.parseOne('{ a.b: 1 }'.split('')[Symbol.iterator]()))
      .toThrow('1:3: Invalid record key: `a.b`.');
  });

  test('reads a key in the tag syntax as its string', () => {
    const record   = Fval1Parser.parseOne('{ Tag@1: 1, a.b@2: 2 }');
    const expected = new FabricRecord([
      ['Tag@1', new FabricInteger(1n)], ['a.b@2', new FabricInteger(2n)]
    ]);

    expect(record.equals(expected)).toBe(true);
  });

  test('reads a value after a key in the tag syntax in the ordinary way', () => {
    expect(() => Fval1Parser.parseOne('{ a.b@1: x.y }'))
      .toThrow('1:10: Unexpected word: `x`.');
    expect(compact('{ a.b@1: 1.5, c: [1.5] }')).toBe('{a.b@1:1.5,c:[1.5]}');
  });

  test.each`
    text                    | message
    ${'{ a.b: 1 }'}         | ${'1:3: Invalid record key: `a.b`.'}
    ${'{ x: 1, a.b: 1 }'}   | ${'1:9: Invalid record key: `a.b`.'}
    ${'{ a .b@1: 1 }'}      | ${'1:5: Unexpected token `.`; expected `:`.'}
    ${'{ a. b@1: 1 }'}      | ${'1:4: Unexpected token `.`; expected `:`.'}
    ${'{ a@1.b: 1 }'}       | ${'1:6: Unexpected token `.`; expected `:`.'}
    ${'{ @sym: 1 }'}        | ${'1:3: Unexpected token `@sym`; expected a record key.'}
    ${'{ x: 1, @a.b@1: 1 }'} | ${'1:9: Unexpected token `@a.b@1`; expected a record key.'}
    ${'{ a.b@1: 1, a.b@1: 2 }'} | ${'1:13: Duplicate key: `a.b@1`.'}
    ${'{ "a.b@1": 1, a.b@1: 2 }'} | ${'1:15: Duplicate key: `a.b@1`.'}
  `('throws a syntax error for $text', ({ text, message }) => {
    expect(() => Fval1Parser.parseOne(text)).toThrow(message);
    expect(() => Fval1Parser.parseOne(text)).toThrow(FabrivalSyntaxError);
  });

  test('takes the same key in different records', () => {
    expect(compact('{ a: { a: 1 }, b: [{ a: 2 }, { a: 3 }] }'))
      .toBe('{a:{a:1},b:[{a:2},{a:3}]}');
  });

  test.each`
    text              | expected
    ${'0x1e5'}        | ${'485'}
    ${'1e5'}          | ${'100000.'}
    ${'1_.5'}         | ${'1.5'}
    ${'1e-_5'}        | ${'0.00001'}
    ${'-0b1010_1010'} | ${'-170'}
    ${'#0x [AB]'}         | ${'#0x[ab]'}
    ${'#0b64 [a@1: AA]'}  | ${'#0b64[a@1:AA]'}
    ${'#0b64 [a.b@2: AA]'} | ${'#0b64[a.b@2:AA]'}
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
    ['#Abc@1'],
    ['#Abc @ 2(1)'],
    ['#Abc@1 1'],
    ['# Abc@1(1)'],
    ['[# fid1: AA #]'],
    ['{ a @ 1: 2 }'],
    ['( : X: 1 ]'],
    ['#0b64 [x: AA =]']
  ])('throws a syntax error for %s', (text) => {
    expect(() => Fval1Parser.parseOne(text)).toThrow(FabrivalSyntaxError);
  });

  test.each`
    text                        | message
    ${'#Abc@1'}                 | ${'1:7: Expected `(`, `[`, or `{`.'}
    ${'#Abc@1 1'}               | ${'1:8: Unexpected token `1`; expected `(`, `[`, or `{`.'}
    ${'#Abc@1()'}               | ${'1:8: Unexpected token `)`; expected a value.'}
    ${'#Abc@1(1 2)'}            | ${'1:10: Unexpected token `2`; expected `)`.'}
    ${'# Abc@1(1)'}             | ${'1:2: Expected a tag.'}
    ${'#'}                      | ${'1:2: Expected a tag.'}
    ${'[# fid1: AA #]'}         | ${'1:3: Expected a tag.'}
    ${'#0x [01 #]'}             | ${'1:9: Unexpected token `#`; expected hex digits or `]`.'}
    ${'[1,]'}                   | ${'1:4: Unexpected token `]`; expected a value.'}
    ${'[1 2]'}                  | ${'1:4: Unexpected token `2`; expected `,` or `]`.'}
    ${'{01: 1}'}                | ${'1:2: Invalid record key: `01`.'}
    ${'{a@0: 1}'}               | ${'1:2: Invalid record key: `a@0`.'}
    ${'#1abc(1)'}               | ${'1:2: Invalid tag: `1abc`.'}
    ${'#Abc@0(1)'}              | ${'1:2: Invalid tag version: `Abc@0`.'}
    ${'#a.b@0(1)'}              | ${'1:2: Invalid tag version: `a.b@0`.'}
    ${'#0b64 [a@0: AA]'}        | ${'1:8: Invalid tag version: `a@0`.'}
    ${'#0b64 [a@01: AA]'}       | ${'1:8: Invalid tag version: `a@01`.'}
    ${'#0b64 [a.1: AA]'}        | ${'1:8: Invalid tag: `a.1`.'}
    ${'[void * 02]'}            | ${'1:9: Invalid number: `02`.'}
    ${'[void * 4294967296]'}    | ${'1:9: Array too long: more than 4294967295 elements.'}
    ${'[1, void * 4294967295]'} | ${'1:12: Array too long: more than 4294967295 elements.'}
    ${'[void * 1000000000000000000000]'} | ${'1:9: Array too long: more than 4294967295 elements.'}
    ${'#0x [01 "x"]'}           | ${'1:9: Unexpected token `"x"`; expected hex digits or `]`.'}
    ${'#0b64 [x: "AA"]'}        | ${'1:11: Unexpected token `"AA"`; expected base64 digits or `]`.'}
    ${'#0x [123]'}              | ${'1:6: Odd number of hex digits: `123`.'}
    ${'#0x [1 23]'}             | ${'1:6: Odd number of hex digits: `123`.'}
    ${'#0b64 [AB]'}             | ${'1:8: Invalid base64 payload: Non-canonical base64url: leftover bits are not zero.'}
    ${'#0b64 [A]'}              | ${'1:8: Invalid base64 payload: Invalid base64url length.'}
    ${'#0b64 [x: _]'}           | ${'1:11: Invalid base64 payload: Invalid base64url length.'}
    ${'#0b64 [x: AA=]'}         | ${'1:11: Invalid base64 payload: Padding is not allowed.'}
    ${'#0b64 [x: AA==+]'}       | ${'1:11: Invalid base64 payload: `+` is a standard base64 character; base64url uses `-` and `_`.'}
    ${'#0b64 [x: AA+/]'}        | ${'1:11: Invalid base64 payload: `+` is a standard base64 character; base64url uses `-` and `_`.'}
    ${'#0b64 [x: A/B=]'}        | ${'1:11: Invalid base64 payload: `/` is a standard base64 character; base64url uses `-` and `_`.'}
    ${'#0b64 [x: AB]'}          | ${'1:11: Invalid base64 payload: Non-canonical base64url: leftover bits are not zero.'}
    ${'= 1'}                     | ${'1:1: Unexpected character: `=`.'}
    ${'##epochNsec(1.5)'}        | ${'1:13: Bad payload for `epochNsec`: expected a value of type `integer`; got `float`.'}
    ${'##epochNsec [1]'}         | ${'1:13: Bad payload for `epochNsec`: expected a value of type `integer`; got `array`.'}
    ${'##""(1)'}                 | ${'1:3: Not a primitive type name: ``.'}
    ${'##"Integer"(1)'}          | ${'1:3: Not a primitive type name: `Integer`.'}
    ${'## epochDay(1)'}          | ${'1:3: Expected a primitive type name.'}
    ${'##'}                      | ${'1:3: Expected a primitive type name.'}
    ${'##(1)'}                   | ${'1:3: Unexpected token `(`; expected a primitive type name.'}
    ${'##epochDay@1(1)'}         | ${'1:3: Not a primitive type name: `epochDay@1`.'}
    ${'##epochDay 1'}            | ${'1:12: Unexpected token `1`; expected `(`, `[`, or `{`.'}
    ${'##epochDay((1))'}         | ${'1:12: Unexpected token `(`; expected a value.'}
    ${'/epochDay(1)'}            | ${'1:1: Unexpected character: `/`.'}
    ${'[= epochDay: 1 =]'}      | ${'1:2: Unexpected character: `=`.'}
    ${'/epochDay: 1'}           | ${'1:1: Unexpected character: `/`.'}
    ${'1 /'}                    | ${'1:3: Unexpected character: `/`.'}
  `('reports $message for $text', ({ text, message }) => {
    expect(() => Fval1Parser.parseOne(text)).toThrow(message);
  });

  test('accepts the forms the tokenizer must keep whole', () => {
    expect(compact('#Abc@2(1)')).toBe('#Abc@2(1)');
    expect(compact('[#Abc@2(1)]')).toBe('[#Abc@2(1)]');
    expect(compact('[ #Abc@2(1)]')).toBe('[#Abc@2(1)]');
    expect(compact('[##epochDay(1)]')).toBe('[##epochDay(1)]');
    expect(compact('#0x[0102]')).toBe('#0x[0102]');
    expect(compact('#0x [x: 01]')).toBe('#0b64[x:AQ]');
    expect(compact('#0b64 [x: -w]')).toBe('#0b64[x:-w]');
    expect(compact('#0b64 [x: _w]')).toBe('#0b64[x:_w]');
  });
});

describe('`bytes` and `hash` values', () => {
  test.each`
    text                                 | expected
    ${'#0x[]'}                           | ${'#0x[]'}
    ${'#0b64[]'}                         | ${'#0x[]'}
    ${'#0x [ ]'}                         | ${'#0x[]'}
    ${'#0x[0102]'}                       | ${'#0x[0102]'}
    ${'#0x [01]'}                        | ${'#0x[01]'}
    ${'#0x/* c */[01]'}                  | ${'#0x[01]'}
    ${'#0x // c\n [01]'}                 | ${'#0x[01]'}
    ${'#0x[ /* c */ 0 1 // c\n ab ]'}    | ${'#0x[01ab]'}
    ${'#0x[0 102 03]'}                   | ${'#0x[010203]'}
    ${'#0x[AbCd]'}                       | ${'#0x[abcd]'}
    ${'#0b64[AQID]'}                     | ${'#0x[010203]'}
    ${'#0b64 [ AQ /* c */ ID ]'}         | ${'#0x[010203]'}
    ${'#0b64[fid1]'}                     | ${'#0x[7e2775]'}
    ${'#0b64[0xAA]'}                     | ${'#0x[d31000]'}
    ${'#0x[fid1:]'}                      | ${'#0b64[fid1:]'}
    ${'#0b64[fid1:]'}                    | ${'#0b64[fid1:]'}
    ${'#0b64 [ fid1: ]'}                 | ${'#0b64[fid1:]'}
    ${'#0x[fid1:0102]'}                  | ${'#0b64[fid1:AQI]'}
    ${'#0x[fid1: 01 02]'}                | ${'#0b64[fid1:AQI]'}
    ${'#0b64[fid1:AQI]'}                 | ${'#0b64[fid1:AQI]'}
    ${'#0b64[fid1 :AQI]'}                | ${'#0b64[fid1:AQI]'}
    ${'#0b64[ fid1 /* c */ : AQI ]'}     | ${'#0b64[fid1:AQI]'}
    ${'#0b64[fid1 // c\n : A QI]'}       | ${'#0b64[fid1:AQI]'}
    ${'#0b64[a.b@1:AA]'}                 | ${'#0b64[a.b@1:AA]'}
    ${'#0x[a.b@1 : 00]'}                 | ${'#0b64[a.b@1:AA]'}
    ${'#0b64[base64:AA]'}                | ${'#0b64[base64:AA]'}
    ${'#0b64[fid1:0xAB]'}                | ${'#0b64[fid1:0xAB]'}
    ${'#0b64[fid1:0XAB]'}                | ${'#0b64[fid1:0XAB]'}
    ${'#0b64[fid1:0b64]'}                | ${'#0b64[fid1:0b64]'}
    ${'#0b64[fid1:base64AA]'}            | ${'#0b64[fid1:base64AA]'}
    ${'[#0x[01], #0b64[x:AQ]]'}          | ${'[#0x[01],#0b64[x:AQ]]'}
    ${'{ a: #0x[01], b: #0b64[x:] }'}    | ${'{a:#0x[01],b:#0b64[x:]}'}
  `('reads $text', ({ text, expected }) => {
    expect(compact(text)).toBe(expected);
    expect(compact(expected)).toBe(expected);
  });

  test('reads an empty hash as a hash of no bytes', () => {
    const empty = new FabricHash(
      new FabricSymbol('fid1'), new FabricBytes(new Uint8Array(0)));

    for (const text of ['#0x[fid1:]', '#0b64[fid1:]', '#0b64 [ fid1 : ]']) {
      expect(Fval1Parser.parseOne(text).equals(empty)).toBe(true);
    }

    expect(Fval1Parser.parseOne('#0x[]')).toBeInstanceOf(FabricBytes);
    expect(Fval1Parser.parseOne('#0b64[]')).toBeInstanceOf(FabricBytes);
  });

  test.each`
    text                        | message
    ${'#0q[00]'}                | ${'1:2: Invalid tag: `0q`.'}
    ${'#0X[00]'}                | ${'1:2: Invalid tag: `0X`.'}
    ${'#0B64[AA]'}              | ${'1:2: Invalid tag: `0B64`.'}
    ${'#0[00]'}                 | ${'1:2: Invalid tag: `0`.'}
    ${'#0b[00]'}                | ${'1:2: Invalid tag: `0b`.'}
    ${'#0x1[]'}                 | ${'1:2: Invalid tag: `0x1`.'}
    ${'#0b64x[]'}               | ${'1:2: Invalid tag: `0b64x`.'}
    ${'#9[]'}                   | ${'1:2: Invalid tag: `9`.'}
    ${'# 0x[]'}                 | ${'1:2: Expected a tag.'}
    ${'#0x(00)'}                | ${'1:4: Unexpected token `(`; expected `[`.'}
    ${'#0x 01'}                 | ${'1:5: Unexpected token `01`; expected `[`.'}
    ${'#0x'}                    | ${'1:4: Expected `[`.'}
    ${'#0x[01'}                 | ${'1:7: Expected hex digits or `]`.'}
    ${'#0b64[fid1:AA'}          | ${'1:14: Expected base64 digits or `]`.'}
    ${'#0x['}                   | ${'1:5: Expected hex digits, a tag, or `]`.'}
    ${'#0x[:01]'}               | ${'1:5: Unexpected token `:`; expected hex digits, a tag, or `]`.'}
    ${'#0b64[,AA]'}             | ${'1:7: Unexpected token `,`; expected base64 digits, a tag, or `]`.'}
    ${'#0x[01:02]'}             | ${'1:5: Invalid tag: `01`.'}
    ${'#0x[01 02:03]'}          | ${'1:10: Unexpected token `:`; expected hex digits or `]`.'}
    ${'#0b64[fid1:AA:BB]'}      | ${'1:14: Unexpected token `:`; expected base64 digits or `]`.'}
    ${'#0x[fid1 0102]'}         | ${'1:5: Invalid hex digits: `fid1`.'}
    ${'#0x[a.b@1 01]'}          | ${'1:5: Unexpected token `a.b@1`; expected hex digits or `]`.'}
    ${'#0b64[a.b@1 AA]'}        | ${'1:7: Unexpected token `a.b@1`; expected base64 digits or `]`.'}
    ${'#0x[fid1:0x01]'}         | ${'1:10: Invalid hex digits: `0x01`.'}
    ${'#0x[01,02]'}             | ${'1:7: Unexpected token `,`; expected hex digits or `]`.'}
    ${'#0x[01_02]'}             | ${'1:5: Invalid hex digits: `01_02`.'}
    ${'#0b64[A_ B,]'}           | ${'1:11: Unexpected token `,`; expected base64 digits or `]`.'}
    ${'#0x[fid1:fid1:]'}        | ${'1:10: Invalid hex digits: `fid1`.'}
    ${'#0b64[1a:AA]'}           | ${'1:7: Invalid tag: `1a`.'}
    ${'#0b64[a-b:AA]'}          | ${'1:7: Invalid tag: `a-b`.'}
    ${'#0b64[(t):AA]'}          | ${'1:7: Unexpected token `(`; expected base64 digits, a tag, or `]`.'}
  `('reports $message for $text', ({ text, message }) => {
    expect(() => Fval1Parser.parseOne(text)).toThrow(message);
    expect(() => Fval1Parser.parseOne(text)).toThrow(FabrivalSyntaxError);
  });

  test('pairs hex digits across runs, comments, and chunks', () => {
    const text = '#0x[0 1/* c */2 // c\n3 4\n5 67]';

    expect(compact(text)).toBe('#0x[01234567]');
    expect(Fval1Stringifier.stringify(
      Fval1Parser.parseOne(text.split('')[Symbol.iterator]()),
      Fval1Stringifier.COMPACT)).toBe('#0x[01234567]');
  });

  test('tells a hash from bytes by the colon, with text delivered a character at a time', () => {
    const readSplit = (text) => Fval1Stringifier.stringify(
      Fval1Parser.parseOne(text.split('')[Symbol.iterator]()),
      Fval1Stringifier.COMPACT);

    expect(readSplit('#0b64[fid1 /* c */ : AQI]')).toBe('#0b64[fid1:AQI]');
    expect(readSplit('#0b64[fid1 /* c */ AQI]')).toBe('#0x[7e27750102]');
    expect(readSplit('#0x[a.b@1\n:01]')).toBe('#0b64[a.b@1:AQ]');
  });
});

describe('float literal range', () => {
  test.each`
    text                         | message
    ${'1e400'}                   | ${'1:1: Number out of range: `1e400`.'}
    ${'-1e309'}                  | ${'1:1: Number out of range: `-1e309`.'}
    ${'+1e309'}                  | ${'1:1: Number out of range: `+1e309`.'}
    ${'1.7976931348623159e308'}  | ${'1:1: Number out of range: `1.7976931348623159e308`.'}
    ${'1_000e1_000'}             | ${'1:1: Number out of range: `1_000e1_000`.'}
    ${'1e-400'}                  | ${'1:1: Number out of range: `1e-400`.'}
    ${'-1e-400'}                 | ${'1:1: Number out of range: `-1e-400`.'}
    ${'0.0001e-400'}             | ${'1:1: Number out of range: `0.0001e-400`.'}
    ${'2.4703282292062327e-324'} | ${'1:1: Number out of range: `2.4703282292062327e-324`.'}
    ${'[1., 1e400]'}             | ${'1:6: Number out of range: `1e400`.'}
    ${'{ a: [\n  1e-400 ] }'}    | ${'2:3: Number out of range: `1e-400`.'}
    ${'##float(1e400)'}          | ${'1:9: Number out of range: `1e400`.'}
  `('reports $message for $text', ({ text, message }) => {
    expect(() => Fval1Parser.parseOne(text)).toThrow(message);
  });

  test.each`
    text                         | expected
    ${'1.7976931348623157e308'}  | ${'1.7976931348623157e+308'}
    ${'-1.7976931348623157e308'} | ${'-1.7976931348623157e+308'}
    ${'1.7976931348623158e308'}  | ${'1.7976931348623157e+308'}
    ${'5e-324'}                  | ${'5e-324'}
    ${'-5e-324'}                 | ${'-5e-324'}
    ${'2.4703282292062328e-324'} | ${'5e-324'}
    ${'1e-320'}                  | ${'1e-320'}
    ${'0.0'}                     | ${'0.'}
    ${'-0.'}                     | ${'-0.'}
    ${'0e5'}                     | ${'0.'}
    ${'0e-400'}                  | ${'0.'}
    ${'0.000e-400'}              | ${'0.'}
    ${'-0.000e400'}              | ${'-0.'}
    ${'.0e999'}                  | ${'0.'}
    ${'infinity'}                | ${'infinity'}
    ${'+infinity'}               | ${'infinity'}
    ${'-infinity'}               | ${'-infinity'}
    ${'nan'}                     | ${'nan'}
  `('reads $text as $expected', ({ text, expected }) => {
    expect(compact(text)).toBe(expected);
  });
});

describe('primitive form, over the type registry', () => {
  // A payload sample per type with the form; the registry drives the loop, so
  // a newly registered type without a sample here fails the test.
  const SAMPLES = {
    boolean:      'true',
    bytes:        '#0x[01]',
    durationDay:  '3',
    durationNsec: '4',
    epochDay:     '5',
    epochNsec:    '6',
    float:        '2.5',
    hash:         '#0b64 [fid1: AQID]',
    integer:      '7',
    keyPair:      '{ algorithm: "x", publicKey: #0x[], privateKey: #0x[] }',
    null:         'null',
    regExp:       '{ source: "a", flags: "", flavor: "es2025" }',
    string:       '"s"',
    symbol:       '@s',
    unavailable:  '{ reason: "pending" }',
    undefined:    'undefined'
  };

  test('parses every type that has the form, and throws a syntax error for every one that lacks it', () => {
    for (const typeName of BaseFabricValue.typeNames) {
      const text = `##${typeName}(${SAMPLES[typeName] ?? '1'})`;

      if (BaseFabricValue.hasPrimitiveForm(typeName)) {
        expect(SAMPLES).toHaveProperty(typeName);
        const value = Fval1Parser.parseOne(text);
        expect(value.typeName).toBe(typeName);
        expect(value)
          .toBeInstanceOf(BaseFabricValue.classForTypeName(typeName));
      } else {
        expect(() => Fval1Parser.parseOne(text))
          .toThrow(`Not a primitive type name: \`${typeName}\`.`);
      }
    }
  });
});

describe('parseStream()', () => {
  test('yields zero values for whitespace-only input', () => {
    expect([...Fval1Parser.parseStream('')]).toStrictEqual([]);
    expect([...Fval1Parser.parseStream(' \n\t// comment\n')]).toStrictEqual([]);
  });

  test('yields values that need no delimiting', () => {
    const values = [...Fval1Parser.parseStream('[1][2]"x"true\n3 4')];
    expect(values.map(
      (v) => Fval1Stringifier.stringify(v, Fval1Stringifier.COMPACT)))
      .toStrictEqual(['[1]', '[2]', '"x"', 'true', '3', '4']);
  });

  test('yields earlier values before throwing on a bad one', () => {
    const got = [];
    expect(() => {
      for (const v of Fval1Parser.parseStream('1 2 ] 3')) {
        got.push(v);
      }
    }).toThrow(FabrivalSyntaxError);
    expect(got.map((v) => v.value)).toStrictEqual([1n, 2n]);
  });

  test('yields each value before reading past the line that ends it', () => {
    const lines = [
      '1\n', '-1.5e3\n', '0x1F\n', '"s\\n"\n', 'true\n', 'null\n', '@sym\n',
      '[1, [2]]\n', '{ a: 1, "b c": {} }\n', '#Abc@1 { a: 1 }\n',
      '##epochDay(2)\n', '#0x [01ff]\n', 'fval1: [3]\n', '[] // c\n'
    ];
    const source   = lineSource(lines);
    const iterator = Fval1Parser.parseStream(source.chunks);

    for (const [i, line] of lines.entries()) {
      const { value, done } = iterator.next();

      expect(done).toBe(false);
      expect(Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT))
        .toBe(compact(line));
      expect(source.pulled()).toBe(i + 1);
    }

    expect(iterator.next().done).toBe(true);
  });
});

describe('control characters in strings', () => {
  test.each`
    text                 | message
    ${'"a\x01b"'}        | ${'1:3: Unescaped control character `\\u{1}` in string.'}
    ${'"\x7f"'}          | ${'1:2: Unescaped control character `\\u{7f}` in string.'}
    ${'"ab\x00"'}        | ${'1:4: Unescaped control character `\\u{0}` in string.'}
    ${'[1,\n "x\x1fy"]'} | ${'2:4: Unescaped control character `\\u{1f}` in string.'}
  `('throws a syntax error for a raw control character: $message', ({ text, message }) => {
    expect(() => Fval1Parser.parseOne(text)).toThrow(FabrivalSyntaxError);
    expect(() => Fval1Parser.parseOne(text)).toThrow(message);
  });

  test.each`
    text            | expected
    ${'"a\tb"'}     | ${'"a\\tb"'}
    ${'"a\nb"'}     | ${'"a\\nb"'}
    ${'"a\rb"'}     | ${'"a\\nb"'}
    ${'"a\r\nb"'}   | ${'"a\\nb"'}
    ${'"a\n\rb"'}   | ${'"a\\n\\nb"'}
    ${'"a\r"'}       | ${'"a\\n"'}
    ${'"a\\u{1}b"'} | ${'"a\\u{1}b"'}
  `('accepts raw tab and line breaks (each one newline), and escapes: $expected', ({ text, expected }) => {
    expect(compact(text)).toBe(expected);
  });
});

describe('BaseValueParser', () => {
  test('is the base of the FVAL1 parser', () => {
    expect(new Fval1Parser('1')).toBeInstanceOf(BaseValueParser);
    expect(Fval1Parser.RESERVED_WORDS).toBe(BaseValueParser.RESERVED_WORDS);
  });

  test('is abstract in its tag check', () => {
    expect(() => new BaseValueParser('#Abc(1)').parseValue())
      .toThrow(FabrivalInternalError);
    expect(new BaseValueParser('[1, "x"]').parseValue().typeName)
      .toBe('array');
  });

  test('admits no parts by default', () => {
    expect(() => new BaseValueParser('[(1)]').parseValue())
      .toThrow('1:2: Unexpected token `(`; expected a value.');
  });

  test('admits no `void` record entry by default', () => {
    expect(() => new BaseValueParser('{ a: void }').parseValue())
      .toThrow('1:6: Unexpected word: `void`.');
  });
});

describe('`void` as a record entry\'s value', () => {
  test.each`
    text                         | message
    ${'{ a: void }'}             | ${'1:6: Unexpected word: `void`.'}
    ${'{ a: 1, a: void }'}       | ${'1:12: Unexpected word: `void`.'}
    ${'[{ a: void }]'}           | ${'1:7: Unexpected word: `void`.'}
    ${'#T@1 { a: void }'}        | ${'1:11: Unexpected word: `void`.'}
    ${'{ a: void * 2 }'}         | ${'1:6: Unexpected word: `void`.'}
  `('is a syntax error in FVAL1: $text', ({ text, message }) => {
    expect(() => Fval1Parser.parseOne(text)).toThrow(message);
    expect(() => Fval1Parser.parseOne(text)).toThrow(FabrivalSyntaxError);
  });
});

describe('a `(` at a value position of a compound literal', () => {
  test.each`
    text                    | message
    ${'[(x)]'}              | ${'1:2: Unexpected token `(`; expected a value.'}
    ${'[1, (x)]'}           | ${'1:5: Unexpected token `(`; expected a value.'}
    ${'[void * (2)]'}       | ${'1:9: Unexpected token `(`; expected a number.'}
    ${'{ (k): 1 }'}         | ${'1:3: Unexpected token `(`; expected a record key.'}
    ${'{ a: (x) }'}         | ${'1:6: Unexpected token `(`; expected a value.'}
    ${'#(t)(1)'}            | ${'1:2: Unexpected token `(`; expected a tag.'}
    ${'#Abc@1((x))'}        | ${'1:8: Unexpected token `(`; expected a value.'}
    ${'#0b64 [(t): AQ]'}    | ${'1:8: Unexpected token `(`; expected base64 digits, a tag, or `]`.'}
    ${'#0b64 [fid1: (e)]'}  | ${'1:14: Unexpected token `(`; expected base64 digits or `]`.'}
    ${'#0x[fid1:(e)]'}      | ${'1:10: Unexpected token `(`; expected hex digits or `]`.'}
    ${'[[[(x)]]]'}          | ${'1:4: Unexpected token `(`; expected a value.'}
    ${'(1)'}                | ${'1:1: Unexpected token `(`; expected a value.'}
  `('is the syntax error it always was in FVAL1: $text', ({ text, message }) => {
    expect(() => Fval1Parser.parseOne(text)).toThrow(message);
    expect(() => Fval1Parser.parseOne(text)).toThrow(FabrivalSyntaxError);
  });
});

describe('the `errors` read option', () => {
  /**
   * Gets what a parse throws.
   *
   * @param {() => *} parse The parse.
   * @returns {*} The error.
   */
  const errorOf = (parse) => {
    try {
      parse();
    } catch (e) {
      return e;
    }
    throw new Error('Expected a throw.');
  };

  test('located (the default): the message has the location', () => {
    const error = errorOf(() => Fval1Parser.parseOne('[1,\n 2', 'f'));

    expect(error.message).toBe('f:2:3: Expected `,` or `]`.');
    expect([error.line, error.column, error.valueIndex])
      .toStrictEqual([2, 3, 0]);

    const explicit = errorOf(() =>
      Fval1Parser.parseOne('[1,\n 2', 'f', { errors: 'located' }));

    expect(explicit.message).toBe(error.message);
  });

  test('minimal: the bare message, and no line or column', () => {
    const error = errorOf(
      () => Fval1Parser.parseOne('[1,\n 2', 'f', { errors: 'minimal' }));

    expect(error).toBeInstanceOf(FabrivalSyntaxError);
    expect(error.message).toBe('Expected `,` or `]`.');
    expect([error.path, error.line, error.column, error.valueIndex])
      .toStrictEqual(['f', null, null, 0]);
  });

  test('a duplicate key is located at its second occurrence, in a stream too', () => {
    for (const errors of ['located', 'minimal']) {
      const error = errorOf(() => {
        const stream = Fval1Parser.parseStream(
          '1\n{\n  a: 1,\n  a: 2\n}', null, { errors });
        for (const value_unused of stream) {
          // Nothing to do.
        }
      });

      expect(error.message).toBe((errors === 'located')
        ? '4:3: Duplicate key: `a`.'
        : 'Duplicate key: `a`.');
      expect(error.valueIndex).toBe(1);
    }
  });

  test('in a stream, the error gives the index of the value being read', () => {
    for (const errors of ['located', 'minimal']) {
      const values = [];
      const error  = errorOf(() => {
        const stream = Fval1Parser.parseStream(
          '1 fval1: [2]\n{ a: 3 } #Abc@1(4', null, { errors });
        for (const value of stream) {
          values.push(value);
        }
      });

      expect(values.length).toBe(3);
      expect(error.valueIndex).toBe(3);
      expect(error.message).toMatch(/Expected `\)`\.$/);
    }
  });

  test('throws an argument error for an unknown option or value', () => {
    expect(() => Fval1Parser.parseOne('1', null, { errors: 'none' }))
      .toThrow('Option `errors` must be `located` or `minimal`; got `none`.');
    const unknown = /** @type {*} */ ({ colors: true });
    expect(() => [...Fval1Parser.parseStream('1', null, unknown)])
      .toThrow('`options` has unrecognized option `colors`.');
  });
});

describe('the tag size limits', () => {
  // Ten components, a 100-character component, and a ten-digit version are
  // each at a limit; one more of any is past it.
  const name  = (n) => 'a'.repeat(n);
  const parts = (n) => Array.from({ length: n }, () => 'a').join('.');
  const max   = `${Array(10).fill(name(100)).join('.')}@1234567890`;

  test.each`
    label                                  | text
    ${'a type tag of ten components'}      | ${`${parts(10)}@1`}
    ${'a type tag of 100 characters'}      | ${`${name(100)}@1`}
    ${'a type tag with a ten-digit version'} | ${'a@1234567890'}
    ${'a type tag at every limit at once'} | ${max}
  `('reads an instance tag that is $label', ({ text }) => {
    const value =
      new FabricInstance(new FabricSymbol(text), new FabricInteger(1n));

    expect(Fval1Parser.parseOne(`#${text}(1)`).equals(value)).toBe(true);
    expect(compact(`#${text}(1)`)).toBe(`#${text}(1)`);
  });

  test.each`
    label                                  | text                  | message
    ${'eleven components'}                 | ${`${parts(11)}@1`}   | ${'Invalid tag'}
    ${'a 101-character component'}         | ${`${name(101)}@1`}   | ${'Invalid tag'}
    ${'a 101-character prefix'}            | ${`${name(101)}.b@1`} | ${'Invalid tag'}
    ${'an eleven-digit version'}           | ${'a@12345678901'}    | ${'Invalid tag version'}
  `('throws a syntax error for an instance tag with $label', ({ text, message }) => {
    expect(() => Fval1Parser.parseOne(`#${text}(1)`))
      .toThrow(`1:2: ${message}: \`${text}\`.`);
  });

  test('throws a syntax error for an instance tag of ten components with no version, as not a type tag', () => {
    expect(() => Fval1Parser.parseOne(`#${parts(10)}(1)`)).toThrow(
      `1:2: Instance tag \`${parts(10)}\` is outside the FVAL1 type tag syntax.`);
  });

  test.each`
    label                       | text                | message
    ${'ten components'}         | ${`${parts(10)}@1`} | ${null}
    ${'100 characters'}         | ${name(100)}        | ${null}
    ${'a ten-digit version'}    | ${'a@9999999999'}   | ${null}
    ${'eleven components'}      | ${`${parts(11)}@1`} | ${'Invalid tag'}
    ${'101 characters'}         | ${name(101)}        | ${'Invalid tag'}
    ${'an eleven-digit version'} | ${'a@99999999999'} | ${'Invalid tag version'}
  `('reads a hash tag of $label, or throws a syntax error for it', ({ text, message }) => {
    const hash = `#0b64 [${text}: AA]`;

    if (message === null) {
      const value = new FabricHash(
        new FabricSymbol(text), new FabricBytes(new Uint8Array([0])));
      expect(Fval1Parser.parseOne(hash).equals(value)).toBe(true);
    } else {
      expect(() => Fval1Parser.parseOne(hash))
        .toThrow(`1:8: ${message}: \`${text}\`.`);
    }
  });

  test.each`
    label                                 | text
    ${'ten components'}                   | ${parts(10)}
    ${'ten components and a version'}     | ${`${parts(10)}@1`}
    ${'100 characters'}                   | ${name(100)}
    ${'a 100-character middle component'} | ${`a.${name(100)}.b`}
    ${'a ten-digit version'}              | ${'a@1234567890'}
    ${'every limit at once'}              | ${max}
  `('reads an unquoted symbol of $label', ({ text }) => {
    expect(Fval1Parser.parseOne(`@${text}`).equals(new FabricSymbol(text)))
      .toBe(true);
    expect(compact(`@${text}`)).toBe(`@${text}`);
  });

  test.each`
    label                                 | text                  | message
    ${'eleven components'}                | ${parts(11)}          | ${'Invalid symbol'}
    ${'eleven components and a version'}  | ${`${parts(11)}@1`}   | ${'Invalid symbol'}
    ${'101 characters'}                   | ${name(101)}          | ${'Invalid symbol'}
    ${'a 101-character middle component'} | ${`a.${name(101)}.b`} | ${'Invalid symbol'}
    ${'an eleven-digit version'}          | ${'a@12345678901'}    | ${'Invalid symbol version'}
  `('throws a syntax error for an unquoted symbol of $label', ({ text, message }) => {
    expect(() => Fval1Parser.parseOne(`@${text}`))
      .toThrow(`1:2: ${message}: \`@${text}\`.`);
  });

  test.each`
    label                       | text
    ${'ten components'}         | ${`${parts(10)}@1`}
    ${'100 characters'}         | ${name(100)}
    ${'a ten-digit version'}    | ${'a@1234567890'}
    ${'every limit at once'}    | ${max}
    ${'a 300-digit number'}     | ${'9'.repeat(300)}
  `('reads an unquoted record key of $label', ({ text }) => {
    expect(Fval1Parser.parseOne(`{ ${text}: 1 }`).sortedKeys)
      .toStrictEqual([text]);
    expect(compact(`{ ${text}: 1 }`)).toBe(`{${text}:1}`);
  });

  test.each`
    label                       | text
    ${'eleven components'}      | ${`${parts(11)}@1`}
    ${'101 characters'}         | ${name(101)}
    ${'a 101-character prefix'} | ${`${name(101)}.b@1`}
    ${'an eleven-digit version'} | ${'a@12345678901'}
  `('throws a syntax error for an unquoted record key of $label', ({ text }) => {
    expect(() => Fval1Parser.parseOne(`{ ${text}: 1 }`))
      .toThrow(`1:3: Invalid record key: \`${text}\`.`);
  });

  // The parser takes an identifier key or tag as one when the tokenizer flags
  // it as one (`Token`'s `isIdentifier`), with no test of its text; the
  // tokenizer does not flag one past the length limit, so `TagSyntax` tests it
  // and the parser throws a syntax error. `TagSyntax` always tests a hash's
  // tag, read as the first run of a digits form. In chunks too, since the
  // length is counted across them.
  test.each`
    label                               | text                       | message
    ${'a 100-character record key'}     | ${`{ ${name(100)}: 1 }`}   | ${null}
    ${'a 101-character record key'}     | ${`{ ${name(101)}: 1 }`}   | ${`1:3: Invalid record key: \`${name(101)}\`.`}
    ${'a 101-character key after another'} | ${`{ a: 1, ${name(101)}: 1 }`} | ${`1:9: Invalid record key: \`${name(101)}\`.`}
    ${'a 100-character hash tag'}       | ${`#0b64 [${name(100)}: AA]`} | ${null}
    ${'a 101-character hash tag'}       | ${`#0b64 [${name(101)}: AA]`} | ${`1:8: Invalid tag: \`${name(101)}\`.`}
  `('reads $label, or throws a syntax error for it, the same through the tokenizer\'s flag, whole or in chunks', ({ text, message }) => {
    const chunksOf = function* chunksOf() {
      for (let at = 0; at < text.length; at += 7) {
        yield text.slice(at, at + 7);
      }
    };

    for (const source of [text, chunksOf()]) {
      if (message === null) {
        expect(Fval1Parser.parseOne(source).equals(Fval1Parser.parseOne(text)))
          .toBe(true);
        expect(compact(text)).toContain(name(100));
      } else {
        expect(() => Fval1Parser.parseOne(source)).toThrow(message);
      }
    }
  });
});

describe('nesting depth', () => {
  const MAX = FormatLimits.MAX_DEPTH;

  /**
   * Makes the text of `count` levels, each opened by `open` and closed by
   * `close`, around `inner`.
   *
   * @param {string} open The text that opens a level.
   * @param {string} inner The text at the bottom.
   * @param {string} close The text that closes a level.
   * @param {number} count How many levels.
   * @returns {string} The text.
   */
  const nest = (open, inner, close, count) =>
    open.repeat(count) + inner + close.repeat(count);

  /**
   * Gets the message of the nesting error located at a column of the first
   * line.
   *
   * @param {number} column The column.
   * @returns {string} The message.
   */
  const tooDeepAt = (column) =>
    `1:${column}: Nesting too deep: more than ${MAX} levels.`;

  /**
   * Splits a text into chunks of seven characters, as an input arriving in
   * pieces delivers it.
   *
   * @param {string} text The text.
   * @yields {string} Each chunk.
   */
  const chunksOf = function* chunksOf(text) {
    for (let at = 0; at < text.length; at += 7) {
      yield text.slice(at, at + 7);
    }
  };

  /**
   * Gets what a function throws.
   *
   * @param {() => *} fn The function.
   * @returns {*} What it throws.
   */
  const thrownBy = (fn) => {
    try {
      fn();
    } catch (e) {
      return e;
    }
    throw new Error('Expected a throw.');
  };

  const KEY_PAIR =
    '##keyPair{algorithm:"A",privateKey:#0x[02],publicKey:#0x[01]}';

  test('is 512 levels', () => {
    expect(MAX).toBe(512);
  });

  // Each row's `open` is one level; `levels` gives how many levels each
  // `open` is.
  test.each`
    label                                  | open          | inner   | close   | levels
    ${'arrays'}                            | ${'['}        | ${''}   | ${']'}  | ${1}
    ${'records'}                           | ${'{a:'}      | ${'1'}  | ${'}'}  | ${1}
    ${'instances, payload in parentheses'} | ${'#T@1('}    | ${'1'}  | ${')'}  | ${1}
    ${'instances, array payload'}          | ${'#T@1['}    | ${''}   | ${']'}  | ${2}
    ${'instances, record payload'}         | ${'#T@1{a:'}  | ${'1'}  | ${'}'}  | ${2}
    ${'arrays with holes'}                 | ${'[void,'}   | ${'1'}  | ${']'}  | ${1}
  `('$label: read at the limit, and a syntax error one level past it at its opening token, whole or in chunks', ({ open, inner, close, levels }) => {
    const atLimit = nest(open, inner, close, MAX / levels);
    const past    = nest(open, inner, close, (MAX / levels) + 1);
    const message = tooDeepAt(((MAX / levels) * open.length) + 1);

    expect(compact(atLimit)).toBe(atLimit);
    expect(compact(chunksOf(atLimit))).toBe(atLimit);
    expect(() => Fval1Parser.parseOne(past)).toThrow(message);
    expect(() => Fval1Parser.parseOne(chunksOf(past))).toThrow(message);
  });

  test.each`
    label       | empty
    ${'array'}  | ${'[]'}
    ${'record'} | ${'{}'}
  `('an empty $label is a level', ({ empty }) => {
    const text = nest('[', empty, ']', MAX - 1);

    expect(compact(text)).toBe(text);
    expect(() => Fval1Parser.parseOne(nest('[', empty, ']', MAX)))
      .toThrow(tooDeepAt(MAX + 1));
  });

  test('throws a syntax error at the opening token of the level past the limit, even when what follows it is malformed', () => {
    expect(() => Fval1Parser.parseOne('['.repeat(MAX) + '[,'))
      .toThrow(tooDeepAt(MAX + 1));
    expect(() => Fval1Parser.parseOne('['.repeat(MAX) + '# T@1(1)'))
      .toThrow(tooDeepAt(MAX + 1));
  });

  test('counts every kind of container as a level, mixed', () => {
    // Five levels: an array, a record, an instance with its payload in
    // parentheses, and an instance with an array payload (two).
    const open  = '[{a:#T@1(#T@1[void,';
    const close = '])}]';
    const units = Math.floor(MAX / 5);
    const rest  = MAX - (units * 5);
    const head  = open.repeat(units) + '['.repeat(rest);
    const tail  = ']'.repeat(rest) + close.repeat(units);

    expect(compact(head + '1' + tail)).toBe(head + '1' + tail);
    expect(() => Fval1Parser.parseOne(head + '{a:1}' + tail))
      .toThrow(tooDeepAt(head.length + 1));
  });

  test('closes levels as it goes: siblings each reach the limit', () => {
    const sibling = nest('[', '', ']', MAX - 1);
    const array   = `[${sibling},${sibling},${sibling}]`;
    const record  = `{a:${sibling},b:${sibling}}`;
    const payload = `#T@1${sibling}`;

    expect(compact(array)).toBe(array);
    expect(compact(record)).toBe(record);
    expect(compact(payload)).toBe(payload);

    const deeper = nest('[', '', ']', MAX);
    const after  = `[${sibling},${sibling},${deeper}]`;
    const column = (2 * (sibling.length + 1)) + 1 + MAX;

    expect(() => Fval1Parser.parseOne(after)).toThrow(tooDeepAt(column));
  });

  test('throws a syntax error for text far past the limit at the same opening token', () => {
    for (const [open, inner, close] of [['[', '', ']'], ['{a:', '1', '}'], ['#T@1(', '1', ')']]) {
      const text = nest(open, inner, close, 100_000);

      expect(() => Fval1Parser.parseOne(text))
        .toThrow(tooDeepAt((MAX * open.length) + 1));
    }
  });

  test('reads a primitive form at the limit: neither the form nor the container that is its payload is a level', () => {
    const atLimit = nest('[', KEY_PAIR, ']', MAX);

    expect(compact(atLimit)).toBe(atLimit);
    expect(compact(nest('[', '##integer(5)', ']', MAX)))
      .toBe(nest('[', '5', ']', MAX));
  });

  test('reads a chain of primitive forms of any length, since none is a level', () => {
    expect(compact(nest('##integer(', '5', ')', 100_000))).toBe('5');
  });

  test('counts a container inside a primitive form\'s payload from the form\'s level', () => {
    const form = '##keyPair{algorithm:[1]}';

    // In range, so the syntax error is about the payload.
    expect(() => Fval1Parser.parseOne(nest('[', form, ']', MAX - 1)))
      .toThrow(`1:${MAX - 1 + 10}: Bad payload for \`keyPair\`: \`algorithm\` must be a value of type \`string\`; got \`array\`.`);
    expect(() => Fval1Parser.parseOne(nest('[', form, ']', MAX)))
      .toThrow(tooDeepAt(MAX + form.indexOf('[') + 1));
  });

  test('locates the syntax error by line and column through whitespace and comments', () => {
    const lines  = '[ // a level\n'.repeat(MAX) + '  /* one more: */ [ 1 ]';
    const blocks = '{ /* k */ a : '.repeat(MAX + 1) + '1' + ' }'.repeat(MAX + 1);

    expect(() => Fval1Parser.parseOne(lines))
      .toThrow(`${MAX + 1}:19: Nesting too deep: more than ${MAX} levels.`);
    expect(() => Fval1Parser.parseOne(blocks))
      .toThrow(tooDeepAt((MAX * 14) + 1));
    expect(compact('[ // a level\n'.repeat(MAX) + ']'.repeat(MAX)))
      .toBe(nest('[', '', ']', MAX));
  });

  test('with minimal errors, throws a syntax error with the bare message', () => {
    const error = thrownBy(() =>
      Fval1Parser.parseOne(nest('[', '', ']', MAX + 1), 'f', { errors: 'minimal' }));

    expect(error).toBeInstanceOf(FabrivalSyntaxError);
    expect(error.message).toBe(`Nesting too deep: more than ${MAX} levels.`);
    expect([error.line, error.column]).toStrictEqual([null, null]);
  });

  test('counts each value of a series afresh', () => {
    const atLimit = nest('[', '', ']', MAX);
    const values  = [...Fval1Parser.parseStream(`${atLimit}\n${atLimit}`)];

    expect(values.length).toBe(2);

    const error = thrownBy(() =>
      [...Fval1Parser.parseStream(`${atLimit}\n${nest('[', '', ']', MAX + 1)}`)]);

    expect(error.message).toBe(`2:${MAX + 1}: Nesting too deep: more than ${MAX} levels.`);
    expect(error.valueIndex).toBe(1);
  });

  test('locates a duplicate key in a record at the limit', () => {
    expect(() => Fval1Parser.parseOne(nest('[', '{a:1,a:2}', ']', MAX - 1)))
      .toThrow(`1:${MAX - 1 + 6}: Duplicate key: \`a\`.`);
  });
});
