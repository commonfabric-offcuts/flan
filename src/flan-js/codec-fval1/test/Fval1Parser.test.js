import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import {
  FabricArray, FabricBlob, FabricBoolean, FabricChar, FabricFloat, FabricHash,
  FabricInt, FabricNull, FabricPickle, FabricQuant, FabricRecord, FabricString,
  FabricSymbol, FabricUndefined
} from '@this/data-model';
import { FlanSyntaxError } from '@this/error';
import { FormatLimits } from '@this/util';
import { chunkySource } from 'flan-tester/unit/chunkySource.js';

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

describe('a source which throws', () => {
  // With something of each kind that the parser looks ahead in.
  const TEXT = [
    'fval1: { // A comment.',
    '  a: [1.5, -2, null, @"b c"], /* Another. */',
    '  "d": #oth@1(1),',
    '  e: #base64[fid1: AQI], f: #0x[01 02],',
    '  g: """',
    '    h \\u{41}',
    '    """',
    '}',
    ''
  ].join('\n');

  test('gives its error, wherever in the text it comes', () => {
    expect(Fval1Parser.parseOne(TEXT)).toBeInstanceOf(FabricRecord);

    for (let at = 0; at <= TEXT.length; at++) {
      const error  = FlanSyntaxError.invalidUtf8(at,
        { path: null, line: 1, column: 1 });
      const source = (function* () {
        yield* chunkySource(TEXT.slice(0, at));
        throw error;
      })();

      let thrown = null;

      try {
        Fval1Parser.parseOne(source);
      } catch (e) {
        thrown = e;
      }

      expect([at, thrown]).toStrictEqual([at, error]);
    }
  });
});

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
    expect(() => Fval1Parser.parseOne('')).toThrow(FlanSyntaxError);
    expect(() => Fval1Parser.parseOne('  // just a comment\n')).toThrow(FlanSyntaxError);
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
      .toThrow(FlanSyntaxError);
  });

  test('throws a syntax error for more than one value', () => {
    expect(() => Fval1Parser.parseOne('1 2')).toThrow(FlanSyntaxError);
    expect(() => Fval1Parser.parseOne('[1][2]')).toThrow(FlanSyntaxError);
  });

  test('reports line and column', () => {
    try {
      Fval1Parser.parseOne('[\n  1,\n  @\n]');
      throw new Error('Should have thrown.');
    } catch (e) {
      expect(e).toBeInstanceOf(FlanSyntaxError);
      expect(e.line).toBe(3);
      expect(e.column).toBe(4);
    }
  });

  test('produces the expected representations', () => {
    const int = Fval1Parser.parseOne('123');
    expect(int).toBeInstanceOf(FabricInt);
    expect(int.value).toBe(123n);

    const float = Fval1Parser.parseOne('1.0');
    expect(float).toBeInstanceOf(FabricFloat);
    expect(float.value).toBe(1);

    const string = Fval1Parser.parseOne('"x"');
    expect(string).toBeInstanceOf(FabricString);
    expect(string.value).toBe('x');

    expect(Fval1Parser.parseOne('true')).toBe(FabricBoolean.TRUE);
    expect(Fval1Parser.parseOne('false')).toBe(FabricBoolean.FALSE);
    expect(Fval1Parser.parseOne('undefined')).toBe(FabricUndefined.INSTANCE);
    expect(Fval1Parser.parseOne('null')).toBe(FabricNull.INSTANCE);

    const array = Fval1Parser.parseOne('[hole, 1]');
    expect(array).toBeInstanceOf(FabricArray);
    expect(array.length).toBe(2);
    expect(array.getElseNull(0)).toBeNull();
    expect(array.getElseNull(1).value).toBe(1n);

    const record = Fval1Parser.parseOne('{ a: 1 }');
    expect(record).toBeInstanceOf(FabricRecord);
    expect([...record.keys()]).toStrictEqual(['a']);

    const blob = Fval1Parser.parseOne('#0x[0102]');
    expect(blob).toBeInstanceOf(FabricBlob);
    expect([...blob.value]).toStrictEqual([1, 2]);
  });

  test('keeps `__proto__` as an ordinary record key', () => {
    const record = Fval1Parser.parseOne('{ "__proto__": 1, constructor: 2 }');
    expect([...record.keys()]).toStrictEqual(['__proto__', 'constructor']);
    expect(compact('{ "__proto__": 1 }')).toBe('{__proto__:1}');
    expect(Fval1Parser.parseOne('{ __proto__: 1 }')
      .equals(Fval1Parser.parseOne('{ "__proto__": 1 }'))).toBe(true);
  });

  test('reads a tag in its syntax as the symbol of itself', () => {
    const tagOf = (text) => Fval1Parser.parseOne(text).tag.string;

    expect(Fval1Parser.parseOne('#Abc@1(1)').tag.typeName).toBe('symbol');
    expect(Fval1Parser.parseOne('#base64 [fid1: AA]').tag.typeName).toBe('symbol');
    expect(tagOf('#Abc@1(1)')).toBe('Abc@1');
    expect(tagOf('#quote@1(1)')).toBe('quote@1');
    expect(tagOf('#a.b.Widget@2(1)')).toBe('a.b.Widget@2');
    expect(tagOf('#base64 [fid1: AA]')).toBe('fid1');
    expect(tagOf('#base64 [a.b@1: AA]')).toBe('a.b@1');
    expect(tagOf(`#${'x'.repeat(100)}@1(1)`))
      .toBe(`${'x'.repeat(100)}@1`);
    expect(tagOf('#a_b@1(1)')).toBe('a_b@1');
    expect(tagOf('#_@1(1)')).toBe('_@1');
    expect(tagOf('#A.b_c.D_@2 [1]')).toBe('A.b_c.D_@2');
    expect(tagOf('#base64 [my_hash: AA]')).toBe('my_hash');
    expect(tagOf('#0x [_: 00]')).toBe('_');
    expect(compact('#quant(si.meter_x@1: 1)')).toBe('#quant(si.meter_x@1:1)');
    expect(tagOf(`#_${'_'.repeat(99)}@1(1)`)).toBe(`${'_'.repeat(100)}@1`);
  });

  test('reads a key, a symbol, or a tag with `_` in it, as an identifier', () => {
    expect(Fval1Parser.parseOne('{ _: 1, a_b: @_x, _1: @_x.y_@1 }')
      .equals(Fval1Parser.parseOne('{ "_": 1, "a_b": @"_x", "_1": @"_x.y_@1" }')))
      .toBe(true);
    expect(compact('{ _: 1, a_b: @_x, _1: @_x.y_@1 }'))
      .toBe('{_:1,_1:@_x.y_@1,a_b:@_x}');
  });

  test.each`
    text                         | message
    ${'#"0x"(1)'}                | ${'1:2: Cannot use the pickle tag `"0x"` in FVAL1: it is not a valid type tag.'}
    ${'#"Abc"(1)'}               | ${'1:2: Cannot use the pickle tag `"Abc"` in FVAL1: it is not a valid type tag.'}
    ${'#"Odd Tag"(1)'}           | ${'1:2: Cannot use the pickle tag `"Odd Tag"` in FVAL1: it is not a valid type tag.'}
    ${'#""(1)'}                  | ${'1:2: Cannot use the pickle tag `""` in FVAL1: it is not a valid type tag.'}
    ${'#com.example.Draft(1)'}      | ${'1:2: Cannot use the pickle tag `com.example.Draft` in FVAL1: it is not a valid type tag.'}
    ${'#Abc(1)'}                 | ${'1:2: Cannot use the pickle tag `Abc` in FVAL1: it is not a valid type tag.'}
    ${'#widget(1)'}              | ${'1:2: Cannot use the pickle tag `widget` in FVAL1: it is not a valid type tag.'}
    ${'#fid1(1)'}                | ${'1:2: Cannot use the pickle tag `fid1` in FVAL1: it is not a valid type tag.'}
    ${'#base64 ["x-y": AA]'}     | ${'1:10: Cannot use the hash tag `"x-y"` in FVAL1: it is not a valid tag.'}
    ${'#base64 ["fid1": AA]'}    | ${'1:10: Cannot use the hash tag `"fid1"` in FVAL1: it is not a valid tag.'}
    ${'#0x ["fid1": 01]'}        | ${'1:6: Cannot use the hash tag `"fid1"` in FVAL1: it is not a valid tag.'}
    ${'#base64 [a.b: AA]'}       | ${'1:10: Cannot use the hash tag `a.b` in FVAL1: it is not a valid tag.'}
    ${'[#x.y(1)]'}               | ${'1:3: Cannot use the pickle tag `x.y` in FVAL1: it is not a valid type tag.'}
    ${'#_x(1)'}                  | ${'1:2: Cannot use the pickle tag `_x` in FVAL1: it is not a valid type tag.'}
    ${'#base64_x[AA]'}           | ${'1:2: Cannot use the pickle tag `base64_x` in FVAL1: it is not a valid type tag.'}
    ${'#quant_(x: 1)'}           | ${'1:2: Cannot use the pickle tag `quant_` in FVAL1: it is not a valid type tag.'}
    ${'#base64 [_x.y: AA]'}      | ${'1:10: Cannot use the hash tag `_x.y` in FVAL1: it is not a valid tag.'}
  `('throws a syntax error for $text, a tag outside its FVAL1 syntax', ({ text, message }) => {
    expect(() => Fval1Parser.parseOne(text)).toThrow(message);
    expect(() => Fval1Parser.parseOne(text)).toThrow(FlanSyntaxError);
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
    expect(() => Fval1Parser.parseOne(text)).toThrow(FlanSyntaxError);
  });

  test.each`
    text                                                | expected
    ${'{ Tag@1: 1 }'}                                   | ${'{Tag@1:1}'}
    ${'{ com.example.Thing@2: 2 }'}                     | ${'{com.example.Thing@2:2}'}
    ${'{ Tag@1: 1, com.example.Thing@2: 2, a: 3, 10: 4 }'} | ${'{10:4,Tag@1:1,a:3,com.example.Thing@2:2}'}
    ${'{ "Tag@1": 1, "a.b@1": 2, "a.b": 3 }'}           | ${'{Tag@1:1,"a.b":3,a.b@1:2}'}
    ${'{ a.b@1: { c.d@2: [{ e@3: 1 }] } }'}             | ${'{a.b@1:{c.d@2:[{e@3:1}]}}'}
    ${'#T@1{ a.b@1: 1 }'}                               | ${'#T@1{a.b@1:1}'}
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
      ['Tag@1', new FabricInt(1n)], ['a.b@2', new FabricInt(2n)]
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
    expect(() => Fval1Parser.parseOne(text)).toThrow(FlanSyntaxError);
  });

  test('takes the same key in different records', () => {
    expect(compact('{ a: { a: 1 }, b: [{ a: 2 }, { a: 3 }] }'))
      .toBe('{a:{a:1},b:[{a:2},{a:3}]}');
  });

  test.each`
    text                     | expected
    ${'0x1e5'}               | ${'485'}
    ${'1e5'}                 | ${'100000.0'}
    ${'1_0.5'}               | ${'10.5'}
    ${'1e-_5'}               | ${'0.00001'}
    ${'-0b1010_1010'}        | ${'-170'}
    ${'#0x [AB]'}            | ${'#0x[ab]'}
    ${'#base64 [a@1: AA]'}   | ${'#base64[a@1:AA]'}
    ${'#base64 [a.b@2: AA]'} | ${'#base64[a.b@2:AA]'}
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
    ['#base64 [x: AA =]']
  ])('throws a syntax error for %s', (text) => {
    expect(() => Fval1Parser.parseOne(text)).toThrow(FlanSyntaxError);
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
    ${'[1,]'}                   | ${'1:3: Trailing comma not allowed.'}
    ${'[1 2]'}                  | ${'1:4: Unexpected token `2`; expected `,` or `]`.'}
    ${')'}                      | ${'1:1: Unmatched `)`.'}
    ${'1 ]'}                    | ${'1:3: Unmatched `]`.'}
    ${'[1]]'}                   | ${'1:4: Unmatched `]`.'}
    ${'{ a: 1 }}'}              | ${'1:9: Unmatched `}`.'}
    ${'[1)'}                    | ${'1:3: Unexpected token `)`; expected `,` or `]`.'}
    ${'[1, )'}                  | ${'1:5: Unexpected token `)`; expected a value.'}
    ${'{01: 1}'}                | ${'1:2: Invalid record key: `01`.'}
    ${'{a@0: 1}'}               | ${'1:2: Invalid record key: `a@0`.'}
    ${'#1abc(1)'}               | ${'1:2: Invalid tag: `1abc`.'}
    ${'#Abc@0(1)'}              | ${'1:2: Invalid tag version: `Abc@0`.'}
    ${'#a.b@0(1)'}              | ${'1:2: Invalid tag version: `a.b@0`.'}
    ${'#base64 [a@0: AA]'}      | ${'1:10: Invalid tag version: `a@0`.'}
    ${'#base64 [a@01: AA]'}     | ${'1:10: Invalid tag version: `a@01`.'}
    ${'#base64 [a.1: AA]'}      | ${'1:10: Invalid tag: `a.1`.'}
    ${'[hole * 02]'}            | ${'1:9: Invalid number: `02`.'}
    ${'[hole * 4294967296]'}    | ${'1:9: Array too long: more than 4294967295 elements.'}
    ${'[1, hole * 4294967295]'} | ${'1:12: Array too long: more than 4294967295 elements.'}
    ${'[hole * 1000000000000000000000]'} | ${'1:9: Array too long: more than 4294967295 elements.'}
    ${'#0x [01 "x"]'}           | ${'1:9: Unexpected token `"x"`; expected hex digits or `]`.'}
    ${'#base64 [x: "AA"]'}      | ${'1:13: Unexpected token `"AA"`; expected base64 digits or `]`.'}
    ${'#0x [123]'}              | ${'1:6: Odd number of hex digits: `123`.'}
    ${'#0x [1 23]'}             | ${'1:6: Odd number of hex digits: `123`.'}
    ${'#base64 [AB]'}           | ${'1:10: Invalid base64 payload: Non-canonical base64url: leftover bits are not zero.'}
    ${'#base64 [A]'}            | ${'1:10: Invalid base64 payload: Invalid base64url length.'}
    ${'#base64 [x: _]'}         | ${'1:13: Invalid base64 payload: Invalid base64url length.'}
    ${'#base64 [x: AA=]'}       | ${'1:13: Invalid base64 payload: Padding is not allowed.'}
    ${'#base64 [x: AA==+]'}     | ${'1:13: Invalid base64 payload: `+` is a standard base64 character; base64url uses `-` and `_`.'}
    ${'#base64 [x: AA+/]'}      | ${'1:13: Invalid base64 payload: `+` is a standard base64 character; base64url uses `-` and `_`.'}
    ${'#base64 [x: A/B=]'}      | ${'1:13: Invalid base64 payload: `/` is a standard base64 character; base64url uses `-` and `_`.'}
    ${'#base64 [x: AB]'}        | ${'1:13: Invalid base64 payload: Non-canonical base64url: leftover bits are not zero.'}
    ${'#base64 [AAAA\u{1f600}]'} | ${'1:14: Unexpected character: `\u{1f600}`.'}
    ${'#base64 [x: AAA\u{1f600}]'} | ${'1:16: Unexpected character: `\u{1f600}`.'}
    ${'= 1'}                     | ${'1:1: Unexpected character: `=`.'}
    ${'#T@1 1'}                  | ${'1:6: Unexpected token `1`; expected `(`, `[`, or `{`.'}
    ${'#T@1((1))'}               | ${'1:6: Unexpected token `(`; expected a value.'}
    ${'/x(1)'}                   | ${'1:1: Unexpected character: `/`.'}
    ${'[= x: 1 =]'}              | ${'1:2: Unexpected character: `=`.'}
    ${'/x: 1'}                   | ${'1:1: Unexpected character: `/`.'}
    ${'1 /'}                    | ${'1:3: Unexpected character: `/`.'}
  `('reports $message for $text', ({ text, message }) => {
    expect(() => Fval1Parser.parseOne(text)).toThrow(message);
  });

  test('accepts the forms the tokenizer must keep whole', () => {
    expect(compact('#Abc@2(1)')).toBe('#Abc@2(1)');
    expect(compact('[#Abc@2(1)]')).toBe('[#Abc@2(1)]');
    expect(compact('[ #Abc@2(1)]')).toBe('[#Abc@2(1)]');
    expect(compact('#0x[0102]')).toBe('#0x[0102]');
    expect(compact('#0x [x: 01]')).toBe('#base64[x:AQ]');
    expect(compact('#base64 [x: -w]')).toBe('#base64[x:-w]');
    expect(compact('#base64 [x: _w]')).toBe('#base64[x:_w]');
  });
});

describe('`blob` and `hash` values', () => {
  test.each`
    text                                 | expected
    ${'#0x[]'}                           | ${'#0x[]'}
    ${'#base64[]'}                       | ${'#0x[]'}
    ${'#0x [ ]'}                         | ${'#0x[]'}
    ${'#0x[0102]'}                       | ${'#0x[0102]'}
    ${'#0x [01]'}                        | ${'#0x[01]'}
    ${'#0x/* c */[01]'}                  | ${'#0x[01]'}
    ${'#0x // c\n [01]'}                 | ${'#0x[01]'}
    ${'#0x[ /* c */ 0 1 // c\n ab ]'}    | ${'#0x[01ab]'}
    ${'#0x[0 102 03]'}                   | ${'#0x[010203]'}
    ${'#0x[AbCd]'}                       | ${'#0x[abcd]'}
    ${'#base64[AQID]'}                   | ${'#0x[010203]'}
    ${'#base64 [ AQ /* c */ ID ]'}       | ${'#0x[010203]'}
    ${'#base64[fid1]'}                   | ${'#0x[7e2775]'}
    ${'#base64[0xAA]'}                   | ${'#0x[d31000]'}
    ${'#0x[fid1:]'}                      | ${'#base64[fid1:]'}
    ${'#base64[fid1:]'}                  | ${'#base64[fid1:]'}
    ${'#base64 [ fid1: ]'}               | ${'#base64[fid1:]'}
    ${'#0x[fid1:0102]'}                  | ${'#base64[fid1:AQI]'}
    ${'#0x[fid1: 01 02]'}                | ${'#base64[fid1:AQI]'}
    ${'#base64[fid1:AQI]'}               | ${'#base64[fid1:AQI]'}
    ${'#base64[fid1 :AQI]'}              | ${'#base64[fid1:AQI]'}
    ${'#base64[ fid1 /* c */ : AQI ]'}   | ${'#base64[fid1:AQI]'}
    ${'#base64[fid1 // c\n : A QI]'}     | ${'#base64[fid1:AQI]'}
    ${'#base64[a.b@1:AA]'}               | ${'#base64[a.b@1:AA]'}
    ${'#0x[a.b@1 : 00]'}                 | ${'#base64[a.b@1:AA]'}
    ${'#base64[base64:AA]'}              | ${'#base64[base64:AA]'}
    ${'#base64[fid1:0xAB]'}              | ${'#base64[fid1:0xAB]'}
    ${'#base64[fid1:0XAB]'}              | ${'#base64[fid1:0XAB]'}
    ${'#base64[fid1:base64AA]'}          | ${'#base64[fid1:base64AA]'}
    ${'[#0x[01], #base64[x:AQ]]'}        | ${'[#0x[01],#base64[x:AQ]]'}
    ${'{ a: #0x[01], b: #base64[x:] }'}  | ${'{a:#0x[01],b:#base64[x:]}'}
  `('reads $text', ({ text, expected }) => {
    expect(compact(text)).toBe(expected);
    expect(compact(expected)).toBe(expected);
  });

  test('reads an empty hash as a hash of no bytes', () => {
    const empty = new FabricHash(
      new FabricSymbol('fid1'), new FabricBlob(new Uint8Array(0)));

    for (const text of ['#0x[fid1:]', '#base64[fid1:]', '#base64 [ fid1 : ]']) {
      expect(Fval1Parser.parseOne(text).equals(empty)).toBe(true);
    }

    expect(Fval1Parser.parseOne('#0x[]')).toBeInstanceOf(FabricBlob);
    expect(Fval1Parser.parseOne('#base64[]')).toBeInstanceOf(FabricBlob);
  });

  test.each`
    text                        | message
    ${'#0q[00]'}                | ${'1:2: Invalid tag: `0q`.'}
    ${'#0X[00]'}                | ${'1:2: Invalid tag: `0X`.'}
    ${'#0b64[AA]'}              | ${'1:2: Invalid tag: `0b64`.'}
    ${'#0[00]'}                 | ${'1:2: Invalid tag: `0`.'}
    ${'#0b[00]'}                | ${'1:2: Invalid tag: `0b`.'}
    ${'#0x1[]'}                 | ${'1:2: Invalid tag: `0x1`.'}
    ${'#base64x[]'}             | ${'1:2: Cannot use the pickle tag `base64x` in FVAL1: it is not a valid type tag.'}
    ${'#Base64[AA]'}            | ${'1:2: Cannot use the pickle tag `Base64` in FVAL1: it is not a valid type tag.'}
    ${'#base64(AA)'}            | ${'1:8: Unexpected token `(`; expected `[`.'}
    ${'#base64'}                | ${'1:8: Expected `[`.'}
    ${'# base64[AA]'}           | ${'1:2: Expected a tag.'}
    ${'#9[]'}                   | ${'1:2: Invalid tag: `9`.'}
    ${'# 0x[]'}                 | ${'1:2: Expected a tag.'}
    ${'#0x(00)'}                | ${'1:4: Unexpected token `(`; expected `[`.'}
    ${'#0x 01'}                 | ${'1:5: Unexpected token `01`; expected `[`.'}
    ${'#0x'}                    | ${'1:4: Expected `[`.'}
    ${'#0x[01'}                 | ${'1:7: Expected hex digits or `]`.'}
    ${'#base64[fid1:AA'}        | ${'1:16: Expected base64 digits or `]`.'}
    ${'#0x['}                   | ${'1:5: Expected hex digits, a tag, or `]`.'}
    ${'#0x[:01]'}               | ${'1:5: Unexpected token `:`; expected hex digits, a tag, or `]`.'}
    ${'#base64[,AA]'}           | ${'1:9: Unexpected token `,`; expected base64 digits, a tag, or `]`.'}
    ${'#0x[01:02]'}             | ${'1:5: Invalid tag: `01`.'}
    ${'#0x[01 02:03]'}          | ${'1:10: Unexpected token `:`; expected hex digits or `]`.'}
    ${'#base64[fid1:AA:BB]'}    | ${'1:16: Unexpected token `:`; expected base64 digits or `]`.'}
    ${'#0x[fid1 0102]'}         | ${'1:5: Invalid hex digits: `fid1`.'}
    ${'#0x[a.b@1 01]'}          | ${'1:5: Unexpected token `a.b@1`; expected hex digits or `]`.'}
    ${'#base64[a.b@1 AA]'}      | ${'1:9: Unexpected token `a.b@1`; expected base64 digits or `]`.'}
    ${'#0x[fid1:0x01]'}         | ${'1:10: Invalid hex digits: `0x01`.'}
    ${'#0x[01,02]'}             | ${'1:7: Unexpected token `,`; expected hex digits or `]`.'}
    ${'#0x[01_02]'}             | ${'1:5: Invalid hex digits: `01_02`.'}
    ${'#base64[A_ B,]'}         | ${'1:13: Unexpected token `,`; expected base64 digits or `]`.'}
    ${'#0x[fid1:fid1:]'}        | ${'1:10: Invalid hex digits: `fid1`.'}
    ${'#base64[1a:AA]'}         | ${'1:9: Invalid tag: `1a`.'}
    ${'#base64[a-b:AA]'}        | ${'1:9: Invalid tag: `a-b`.'}
    ${'#base64[(t):AA]'}        | ${'1:9: Unexpected token `(`; expected base64 digits, a tag, or `]`.'}
  `('reports $message for $text', ({ text, message }) => {
    expect(() => Fval1Parser.parseOne(text)).toThrow(message);
    expect(() => Fval1Parser.parseOne(text)).toThrow(FlanSyntaxError);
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

    expect(readSplit('#base64[fid1 /* c */ : AQI]')).toBe('#base64[fid1:AQI]');
    expect(readSplit('#base64[fid1 /* c */ AQI]')).toBe('#0x[7e27750102]');
    expect(readSplit('#0x[a.b@1\n:01]')).toBe('#base64[a.b@1:AQ]');
  });
});

describe('`char` values', () => {
  test.each`
    text                           | value
    ${'#char("a")'}                | ${0x61}
    ${'#char ( "a" )'}             | ${0x61}
    ${'#char/*c*/(//c\n97/*c*/)'}  | ${0x61}
    ${'#char(0x1_f600)'}           | ${0x1f600}
    ${'#char("\u{1f600}")'}        | ${0x1f600}
    ${'#char("\\u{d83d}")'}        | ${0xd83d}
    ${'#char("""\n\n""")'}         | ${0x0a}
    ${'#char(@a)'}                 | ${0x61}
    ${'#char(@"\\u{d83d}")'}       | ${0xd83d}
  `('reads $text, by itself and in an array', ({ text, value }) => {
    const expected = new FabricChar(value);

    expect(Fval1Parser.parseOne(text).equals(expected)).toBe(true);
    expect(Fval1Parser.parseOne(`[${text}]`)
      .equals(new FabricArray([expected]))).toBe(true);
  });

  test.each`
    text                 | message
    ${'#char["a"]'}      | ${'1:6: Cannot use a `[` after `#char`: write `#char(<value>)`.'}
    ${'#char {}'}        | ${'1:7: Unexpected token `{`; expected `(`.'}
    ${'#char("")'}       | ${'1:7: A `char` must be one code point; got a `string` of 0 code points.'}
    ${'#char(0x110000)'} | ${'1:7: Code point out of range: `0x110000`.'}
    ${'#char(@ab)'}      | ${'1:7: A `char` must be one code point; got a `symbol` of 2 code points.'}
    ${'#char(1.0)'}      | ${'1:7: Unexpected token `1.0`; expected a string, a symbol, or an `int`.'}
    ${'#char("a" 1)'}    | ${'1:11: Unexpected token `1`; expected `)`.'}
  `('throws a syntax error for $text', ({ text, message }) => {
    expect(() => Fval1Parser.parseOne(text)).toThrow(FlanSyntaxError);
    expect(() => Fval1Parser.parseOne(text)).toThrow(message);
  });

  test('reads `#char@1` and `#char.x@1` as pickles', () => {
    expect(Fval1Parser.parseOne('#char@1(1)').typeName).toBe('pickle');
    expect(Fval1Parser.parseOne('#char.x@1(1)').typeName).toBe('pickle');
  });
});

describe('`quant` values', () => {
  const quant = (unit, value) => new FabricQuant(new FabricSymbol(unit),
    (typeof value === 'bigint') ? new FabricInt(value) : new FabricFloat(value));

  test.each`
    text                                  | unit                     | value
    ${'#quant(epochDay: 7)'}              | ${'epochDay'}            | ${7n}
    ${'#quant ( epochDay : 0x7 )'}        | ${'epochDay'}            | ${7n}
    ${'#quant/*c*/(//c\nx/*c*/:/*c*/-5)'} | ${'x'}                   | ${-5n}
    ${'#quant(x: 7.0)'}                   | ${'x'}                   | ${7}
    ${'#quant(x: -0.0)'}                  | ${'x'}                   | ${-0}
    ${'#quant(x: nan)'}                   | ${'x'}                   | ${NaN}
    ${'#quant(x: -infinity)'}             | ${'x'}                   | ${-Infinity}
    ${'#quant(x: +1_000)'}                | ${'x'}                   | ${1000n}
    ${'#quant(com.example.Furlong@2: 3)'} | ${'com.example.Furlong@2'} | ${3n}
    ${'#quant(quant: 0)'}                 | ${'quant'}               | ${0n}
  `('reads $text', ({ text, unit, value }) => {
    expect(Fval1Parser.parseOne(text).equals(quant(unit, value))).toBe(true);
    expect(Fval1Parser.parseOne(text.split('')[Symbol.iterator]())
      .equals(quant(unit, value))).toBe(true);
  });

  test('reads `#quant@1` and `#quant.x@1` as pickles', () => {
    expect(Fval1Parser.parseOne('#quant@1(1)').typeName).toBe('pickle');
    expect(Fval1Parser.parseOne('#quant.x@1(1)').typeName).toBe('pickle');
  });

  test('reads `#base64@1` and `#base64.x@1` as pickles', () => {
    expect(Fval1Parser.parseOne('#base64@1(1)').typeName).toBe('pickle');
    expect(Fval1Parser.parseOne('#base64.x@1(1)').typeName).toBe('pickle');
  });

  test('reads a `quant` as no level of nesting', () => {
    const MAX  = FormatLimits.MAX_DEPTH;
    const text = `${'['.repeat(MAX)}#quant(x: 1)${']'.repeat(MAX)}`;

    expect(compact(text)).toBe(text.replace('#quant(x: 1)', '#quant(x:1)'));
  });

  test.each`
    text                         | message
    ${'#quant'}                  | ${'1:7: Expected `(`.'}
    ${'#quant {}'}               | ${'1:8: Unexpected token `{`; expected `(`.'}
    ${'#quant[x: 1]'}            | ${'1:7: Cannot use a `[` after `#quant`: write `#quant(<unit>: <value>)`.'}
    ${'#quant ()'}               | ${'1:9: Unexpected token `)`; expected a unit.'}
    ${'#quant(x)'}               | ${'1:9: Unexpected token `)`; expected `:`.'}
    ${'#quant(x:)'}              | ${'1:10: Unexpected token `)`; expected a number.'}
    ${'#quant(x: 1 2)'}          | ${'1:13: Unexpected token `2`; expected `)`.'}
    ${'#quant(x: "1")'}          | ${'1:11: Unexpected token `"1"`; expected a number.'}
    ${'#quant(x: true)'}         | ${'1:11: Unexpected token `true`; expected a number.'}
    ${'#quant(x: (1))'}          | ${'1:11: Unexpected token `(`; expected a number.'}
    ${'#quant((x): 1)'}          | ${'1:8: Unexpected token `(`; expected a unit.'}
    ${'#quant("x": 1)'}          | ${'1:8: Cannot use the quant unit `"x"` in FVAL1: it is not a valid tag.'}
    ${'#quant(a.b: 1)'}          | ${'1:8: Cannot use the quant unit `a.b` in FVAL1: it is not a valid tag.'}
    ${'#quant(x@0: 1)'}          | ${'1:8: Invalid tag version: `x@0`.'}
    ${'#quant(x: 007)'}          | ${'1:11: Invalid number: `007`.'}
    ${'#quant(x: 1e400)'}        | ${'1:11: Number out of range: `1e400`.'}
    ${'# quant(x: 1)'}           | ${'1:2: Expected a tag.'}
    ${'#Quant(x: 1)'}            | ${'1:2: Cannot use the pickle tag `Quant` in FVAL1: it is not a valid type tag.'}
  `('throws a syntax error for $text', ({ text, message }) => {
    expect(() => Fval1Parser.parseOne(text)).toThrow(FlanSyntaxError);
    expect(() => Fval1Parser.parseOne(text)).toThrow(message);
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
    ${'[1.0, 1e400]'}            | ${'1:7: Number out of range: `1e400`.'}
    ${'{ a: [\n  1e-400 ] }'}    | ${'2:3: Number out of range: `1e-400`.'}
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
    ${'0.0'}                     | ${'0.0'}
    ${'-0.0'}                    | ${'-0.0'}
    ${'0e5'}                     | ${'0.0'}
    ${'0e-400'}                  | ${'0.0'}
    ${'0.000e-400'}              | ${'0.0'}
    ${'-0.000e400'}              | ${'-0.0'}
    ${'0.0e999'}                 | ${'0.0'}
    ${'infinity'}                | ${'infinity'}
    ${'+infinity'}               | ${'infinity'}
    ${'-infinity'}               | ${'-infinity'}
    ${'nan'}                     | ${'nan'}
  `('reads $text as $expected', ({ text, expected }) => {
    expect(compact(text)).toBe(expected);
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
    }).toThrow(FlanSyntaxError);
    expect(got.map((v) => v.value)).toStrictEqual([1n, 2n]);
  });

  test('yields each value before reading past the line that ends it', () => {
    const lines = [
      '1\n', '-1.5e3\n', '0x1F\n', '"s\\n"\n', 'true\n', 'null\n', '@sym\n',
      '[1, [2]]\n', '{ a: 1, "b c": {} }\n', '#Abc@1 { a: 1 }\n',
      '#EpochDay@1(2)\n', '#0x [01ff]\n', 'fval1: [3]\n', '[] // c\n'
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

describe('parseNext()', () => {
  /**
   * Parses the next value of a text, and gives it compactly, with the rest.
   *
   * @param {string} text The text.
   * @returns {Array<?string>} The value compactly (`null` for none), and the
   *   text after what was consumed.
   */
  const next = (text) => {
    const { value, length } = Fval1Parser.parseNext(text);
    const written = (value === null)
      ? null
      : Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT);

    return [written, text.slice(length)];
  };

  test('consumes what is before a value, and the value, and nothing after it', () => {
    expect(next('  123\nX')).toStrictEqual(['123', '\nX']);
    expect(next('[1, 2]  X')).toStrictEqual(['[1,2]', '  X']);
    expect(next('{a: 1}{b: 2}')).toStrictEqual(['{a:1}', '{b: 2}']);
    expect(next('/* c */ // d\n @sym  {')).toStrictEqual(['@sym', '  {']);
    expect(next('#Abc@1 { a: 1 } Y')).toStrictEqual(['#Abc@1{a:1}', ' Y']);
    expect(next('fval1: "s" 6')).toStrictEqual(['"s"', ' 6']);
    expect(next('-infinity,')).toStrictEqual(['-infinity', ',']);
  });

  test('gives `null` at the end, having consumed everything', () => {
    expect(next('')).toStrictEqual([null, '']);
    expect(next(' \n// c\n')).toStrictEqual([null, '']);
  });

  test('throws for a prefix with no value after it', () => {
    expect(() => Fval1Parser.parseNext('fval1: ')).toThrow('1:8: Expected a value; found none.');
  });

  test('reads no further into a chunk source than the value needs', () => {
    const source = lineSource(['[1,\n', '2]\n', '3\n']);

    expect(Fval1Parser.parseNext(source.chunks).length).toBe(6);
    expect(source.pulled()).toBe(2);
  });

  test.each`
    text
    ${'[]'}
    ${'{ }'}
    ${'{a: 1}'}
    ${'"a"'}
    ${'#0x[]'}
    ${'#0x [ ]'}
    ${'#0x[00]'}
    ${'#base64[]'}
    ${'#base64[AA ]'}
    ${'#base64[fid1: AA]'}
    ${'#quant(m: 1)'}
    ${'#a@1[]'}
    ${'#a@1{}'}
    ${'#.a()'}
  `('reads nothing past a value which is complete: $text', ({ text }) => {
    const chunks = (function* () {
      yield* text;
      throw new Error('Read on.');
    })();

    expect(Fval1Parser.parseNext(chunks).value).not.toBeNull();
  });

  test('locates an error from the `origin` read option', () => {
    const origin = { line: 3, column: 5 };

    expect(() => Fval1Parser.parseNext(' ]', 'stdin', { origin }))
      .toThrow('stdin:3:6: Unmatched `]`.');
    expect(() => Fval1Parser.parseNext('1\n ]', 'stdin', { origin }))
      .not.toThrow();
    expect(() => Fval1Parser.parseNext('\n ]', 'stdin',
      { origin: { line: 3, column: 1, afterCR: true } }))
      .toThrow('stdin:3:2: Unmatched `]`.');
  });
});

describe('control characters in strings', () => {
  test.each`
    text                 | message
    ${'"a\x01b"'}        | ${'1:3: Control character `\\u{1}` in a string must be escaped.'}
    ${'"\x7f"'}          | ${'1:2: Control character `\\u{7f}` in a string must be escaped.'}
    ${'"ab\x00"'}        | ${'1:4: Control character `\\u{0}` in a string must be escaped.'}
    ${'[1,\n "x\x1fy"]'} | ${'2:4: Control character `\\u{1f}` in a string must be escaped.'}
  `('throws a syntax error for a raw control character: $message', ({ text, message }) => {
    expect(() => Fval1Parser.parseOne(text)).toThrow(FlanSyntaxError);
    expect(() => Fval1Parser.parseOne(text)).toThrow(message);
  });

  test.each`
    text            | expected
    ${'"a\tb"'}     | ${'"a\\tb"'}
    ${'"a\\u{1}b"'} | ${'"a\\u{1}b"'}
  `('accepts a raw tab, and escapes: $expected', ({ text, expected }) => {
    expect(compact(text)).toBe(expected);
  });

  test.each`
    text              | message
    ${'"a\nb"'}       | ${'1:3: Unterminated string.'}
    ${'"a\rb"'}       | ${'1:3: Unterminated string.'}
    ${'"a\r\nb"'}     | ${'1:3: Unterminated string.'}
    ${'"a\\\nb"'}     | ${'1:3: Unterminated string.'}
    ${'"a\\\r\nb"'}   | ${'1:3: Unterminated string.'}
    ${'["a", "b\n"]'} | ${'1:9: Unterminated string.'}
  `('throws a syntax error where a single-line string\'s line ends: $message', ({ text, message }) => {
    expect(() => Fval1Parser.parseOne(text)).toThrow(FlanSyntaxError);
    expect(() => Fval1Parser.parseOne(text)).toThrow(message);
  });
});

describe('`void` or `delete` as a record entry\'s value', () => {
  test.each`
    text                         | message
    ${'{ a: void }'}             | ${'1:6: Unexpected word: `void`.'}
    ${'{ a: 1, a: void }'}       | ${'1:12: Unexpected word: `void`.'}
    ${'[{ a: void }]'}           | ${'1:7: Unexpected word: `void`.'}
    ${'#T@1 { a: void }'}        | ${'1:11: Unexpected word: `void`.'}
    ${'{ a: void * 2 }'}         | ${'1:6: Unexpected word: `void`.'}
    ${'{ a: delete }'}           | ${'1:6: Unexpected word: `delete`.'}
    ${'{ a: 1, a: delete }'}     | ${'1:12: Unexpected word: `delete`.'}
  `('is a syntax error in FVAL1: $text', ({ text, message }) => {
    expect(() => Fval1Parser.parseOne(text)).toThrow(message);
    expect(() => Fval1Parser.parseOne(text)).toThrow(FlanSyntaxError);
  });
});

describe('`...` in a compound literal', () => {
  test.each`
    text                     | message
    ${'[...[1]]'}            | ${'1:2: Unexpected token `.`; expected a value.'}
    ${'[1, ...x]'}           | ${'1:5: Unexpected token `.`; expected a value.'}
    ${'{ ...{} }'}           | ${'1:3: Unexpected token `.`; expected a record key.'}
    ${'{ a: 1, ...r }'}      | ${'1:9: Unexpected token `.`; expected a record key.'}
    ${'#T@1 [...x]'}         | ${'1:7: Unexpected token `.`; expected a value.'}
    ${'[1 ...x]'}            | ${'1:4: Unexpected token `.`; expected `,` or `]`.'}
  `('is a syntax error in FVAL1, at its first `.`: $text', ({ text, message }) => {
    expect(() => Fval1Parser.parseOne(text)).toThrow(message);
    expect(() => Fval1Parser.parseOne(text)).toThrow(FlanSyntaxError);
  });
});

describe('what Flan reads as an expression at a value position', () => {
  test.each`
    text                     | message
    ${'[value]'}             | ${'1:2: Unexpected word: `value`.'}
    ${'{ a: value }'}        | ${'1:6: Unexpected word: `value`.'}
    ${'#T@1 [value]'}        | ${'1:7: Unexpected word: `value`.'}
    ${'[1 .class]'}          | ${'1:4: Unexpected token `.`; expected `,` or `]`.'}
    ${'[[1][0]]'}            | ${'1:5: Unexpected token `[`; expected `,` or `]`.'}
    ${'{ a: "x".length }'}   | ${'1:9: Unexpected token `.`; expected `,` or `}`.'}
    ${'[hole * n]'}          | ${'1:9: Unexpected token `n`; expected a number.'}
    ${'[hole * "x"]'}        | ${'1:9: Unexpected token `"x"`; expected a number.'}
    ${'[1 2]'}               | ${'1:4: Unexpected token `2`; expected `,` or `]`.'}
  `('is the syntax error it is in FVAL1: $text', ({ text, message }) => {
    expect(() => Fval1Parser.parseOne(text)).toThrow(message);
    expect(() => Fval1Parser.parseOne(text)).toThrow(FlanSyntaxError);
  });
});

describe('a `(` at a value position of a compound literal', () => {
  test.each`
    text                     | message
    ${'[(x)]'}               | ${'1:2: Unexpected token `(`; expected a value.'}
    ${'[1, (x)]'}            | ${'1:5: Unexpected token `(`; expected a value.'}
    ${'[hole * (2)]'}        | ${'1:9: Unexpected token `(`; expected a number.'}
    ${'{ (k): 1 }'}          | ${'1:3: Unexpected token `(`; expected a record key.'}
    ${'{ a: (x) }'}          | ${'1:6: Unexpected token `(`; expected a value.'}
    ${'#(t)(1)'}             | ${'1:2: Unexpected token `(`; expected a tag.'}
    ${'#Abc@1((x))'}         | ${'1:8: Unexpected token `(`; expected a value.'}
    ${'#base64 [(t): AQ]'}   | ${'1:10: Unexpected token `(`; expected base64 digits, a tag, or `]`.'}
    ${'#base64 [fid1: (e)]'} | ${'1:16: Unexpected token `(`; expected base64 digits or `]`.'}
    ${'#0x[fid1:(e)]'}       | ${'1:10: Unexpected token `(`; expected hex digits or `]`.'}
    ${'[[[(x)]]]'}           | ${'1:4: Unexpected token `(`; expected a value.'}
    ${'(1)'}                 | ${'1:1: Unexpected token `(`; expected a value.'}
  `('is the syntax error it always was in FVAL1: $text', ({ text, message }) => {
    expect(() => Fval1Parser.parseOne(text)).toThrow(message);
    expect(() => Fval1Parser.parseOne(text)).toThrow(FlanSyntaxError);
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

    expect(error).toBeInstanceOf(FlanSyntaxError);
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
  `('reads a pickle tag that is $label', ({ text }) => {
    const value =
      new FabricPickle(new FabricSymbol(text), new FabricInt(1n));

    expect(Fval1Parser.parseOne(`#${text}(1)`).equals(value)).toBe(true);
    expect(compact(`#${text}(1)`)).toBe(`#${text}(1)`);
  });

  test.each`
    label                                  | text                  | message
    ${'eleven components'}                 | ${`${parts(11)}@1`}   | ${'Invalid tag'}
    ${'a 101-character component'}         | ${`${name(101)}@1`}   | ${'Invalid tag'}
    ${'a 101-character prefix'}            | ${`${name(101)}.b@1`} | ${'Invalid tag'}
    ${'an eleven-digit version'}           | ${'a@12345678901'}    | ${'Invalid tag version'}
  `('throws a syntax error for a pickle tag with $label', ({ text, message }) => {
    expect(() => Fval1Parser.parseOne(`#${text}(1)`))
      .toThrow(`1:2: ${message}: \`${text}\`.`);
  });

  test('throws a syntax error for a pickle tag of ten components with no version, as not a type tag', () => {
    expect(() => Fval1Parser.parseOne(`#${parts(10)}(1)`)).toThrow(
      `1:2: Cannot use the pickle tag \`${parts(10)}\` in FVAL1: it is not a valid type tag.`);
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
    const hash = `#base64 [${text}: AA]`;

    if (message === null) {
      const value = new FabricHash(
        new FabricSymbol(text), new FabricBlob(new Uint8Array([0])));
      expect(Fval1Parser.parseOne(hash).equals(value)).toBe(true);
    } else {
      expect(() => Fval1Parser.parseOne(hash))
        .toThrow(`1:10: ${message}: \`${text}\`.`);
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
    expect([...Fval1Parser.parseOne(`{ ${text}: 1 }`).keys()])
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
    label                                  | text                            | message
    ${'a 100-character record key'}        | ${`{ ${name(100)}: 1 }`}        | ${null}
    ${'a 101-character record key'}        | ${`{ ${name(101)}: 1 }`}        | ${`1:3: Invalid record key: \`${name(101)}\`.`}
    ${'a 101-character key after another'} | ${`{ a: 1, ${name(101)}: 1 }`}  | ${`1:9: Invalid record key: \`${name(101)}\`.`}
    ${'a 100-character hash tag'}          | ${`#base64 [${name(100)}: AA]`} | ${null}
    ${'a 101-character hash tag'}          | ${`#base64 [${name(101)}: AA]`} | ${`1:10: Invalid tag: \`${name(101)}\`.`}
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

  test('is 512 levels', () => {
    expect(MAX).toBe(512);
  });

  // Each row's `open` is one level; `levels` gives how many levels each
  // `open` is.
  test.each`
    label                                  | open          | inner   | close   | levels
    ${'arrays'}                            | ${'['}        | ${''}   | ${']'}  | ${1}
    ${'records'}                           | ${'{a:'}      | ${'1'}  | ${'}'}  | ${1}
    ${'pickles, payload in parentheses'}   | ${'#T@1('}    | ${'1'}  | ${')'}  | ${1}
    ${'pickles, array payload'}            | ${'#T@1['}    | ${''}   | ${']'}  | ${2}
    ${'pickles, record payload'}           | ${'#T@1{a:'}  | ${'1'}  | ${'}'}  | ${2}
    ${'arrays with holes'}                 | ${'[hole,'}   | ${'1'}  | ${']'}  | ${1}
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
    // Five levels: an array, a record, a pickle with its payload in
    // parentheses, and a pickle with an array payload (two).
    const open  = '[{a:#T@1(#T@1[hole,';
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

    expect(error).toBeInstanceOf(FlanSyntaxError);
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
