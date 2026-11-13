import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { Fvj1Parser, Fvj1Stringifier } from '@this/codec-fvj1';
import { JsonParser } from '@this/codec-json';
import {
  FabricArray, FabricBytes, FabricFloat, FabricGlobals, FabricHash,
  FabricInstance, FabricInteger, FabricKeyPair, FabricRecord, FabricString,
  FabricSymbol
} from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError, FabrivalSyntaxError } from '@this/error';
import { Environment, Expression } from '@this/expression';
import { Span, SpanKind } from '@this/output';
import { Base64Url, FormatLimits } from '@this/util';

const compact = (value) =>
  Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT);

// A value as Flan reads it, which may have tags FVAL1 cannot carry.
const program = (text) => Expression.parse(text).evaluate(Environment.EMPTY);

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

/**
 * Makes a chunk source delivering a text in chunks of varying small sizes.
 *
 * @param {string} text The text.
 * @yields {string} The chunks.
 */
function* chunky(text) {
  let size = 1;

  for (let at = 0; at < text.length; /* empty */) {
    yield text.slice(at, at + size);
    at   += size;
    size  = (size % 3) + 1;
  }
}

/**
 * Runs a function which is expected to throw, and returns what it threw.
 *
 * @param {Function} fn The function.
 * @returns {*} The thrown value, or `null` if nothing was thrown.
 */
function thrownBy(fn) {
  try {
    fn();
    return null;
  } catch (e) {
    return e;
  }
}

describe('Fvj1Stringifier.stringify()', () => {
  test.each`
    literal                                            | text
    ${'null'}                                          | ${'fvj1:null'}
    ${'true'}                                          | ${'fvj1:true'}
    ${'42.'}                                           | ${'fvj1:42'}
    ${'0.1'}                                           | ${'fvj1:0.1'}
    ${'1e21'}                                          | ${'fvj1:1e+21'}
    ${'-0.'}                                           | ${'fvj1:{"/SpecialNumber@1":"-0"}'}
    ${'nan'}                                           | ${'fvj1:{"/SpecialNumber@1":"NaN"}'}
    ${'-infinity'}                                     | ${'fvj1:{"/SpecialNumber@1":"-Infinity"}'}
    ${'0'}                                             | ${'fvj1:{"/BigInt@1":"AA"}'}
    ${'128'}                                           | ${'fvj1:{"/BigInt@1":"AIA"}'}
    ${'-129'}                                          | ${'fvj1:{"/BigInt@1":"_38"}'}
    ${'"a\\"b\\\\c/\\n\\u{1}\\u{7f}\\u{d800}"'}        | ${'fvj1:"a\\"b\\\\c/\\n\\u0001\x7f\\ud800"'}
    ${'undefined'}                                     | ${'fvj1:{"/Undefined@1":null}'}
    ${'@sym'}                                          | ${'fvj1:{"/Symbol@1":"sym"}'}
    ${'#0x [ff]'}                                   | ${'fvj1:{"/Bytes@1":"_w"}'}
    ${'#0b64 [t: AA]'}                                   | ${'fvj1:{"/Hash@1":{"hash":"AA","tag":"t"}}'}
    ${'##epochDay(20000)'}                         | ${'fvj1:{"/EpochDay@1":"TiA"}'}
    ${'[void, void, 1]'}                               | ${'fvj1:[{"/hole":2},{"/BigInt@1":"AQ"}]'}
    ${'{ b: 1., a: 2. }'}                              | ${'fvj1:{"a":2,"b":1}'}
    ${'{ "/a": 1. }'}                                  | ${'fvj1:{"/quote":{"/a":1}}'}
    ${'{ "/a": 1 }'}                                   | ${'fvj1:{"/object":{"/a":{"/BigInt@1":"AQ"}}}'}
    ${'#Donut@2 [1.]'}                                 | ${'fvj1:{"/Donut@2":[1]}'}
    ${'#sys.beep.Boop@1(null)'}                        | ${'fvj1:{"/sys.beep.Boop@1":null}'}
    ${'#core.Thing@1(null)'}                           | ${'fvj1:{"/core.Thing@1":null}'}
    ${'#sys.Bytes@1(null)'}                            | ${'fvj1:{"/sys.Bytes@1":null}'}
    ${'#widget@1(1.)'}                                 | ${'fvj1:{"/widget@1":1}'}
    ${'#quote@1(1.)'}                                  | ${'fvj1:{"/quote@1":1}'}
    ${'#bytes@1(1.)'}                                  | ${'fvj1:{"/bytes@1":1}'}
    ${'#Sys.Boop@1(1.)'}                               | ${'fvj1:{"/Sys.Boop@1":1}'}
    ${'#sys.boop@1(1.)'}                               | ${'fvj1:{"/sys.boop@1":1}'}
  `('writes $literal as $text', ({ literal, text }) => {
    expect(Fvj1Stringifier.stringify(Fval1Parser.parseOne(literal))).toBe(text);
  });

  test('throws a runtime error writing an instance whose tag is not a type tag', () => {
    for (const [literal, tag] of [
      ['#"x y"(1)', 'x y'], ['#""(1)', ''],
      ['#widget(1)', 'widget'], ['#Abc(1)', 'Abc'],
      ['#fid1(1)', 'fid1'], ['#quote(1)', 'quote'],
      ['#object(1)', 'object'], ['#hole(1)', 'hole'],
      ['#"Abc@0"(1)', 'Abc@0'], ['#core.Globals(1)', 'core.Globals'],
      ['#a.widget(1)', 'a.widget'],
      ['#sys.Boop(1)', 'sys.Boop'], ['#"sys_x.Boop@1"(1)', 'sys_x.Boop@1'],
      ['#"sys..Boop@1"(1)', 'sys..Boop@1'], ['#".Boop@1"(1)', '.Boop@1'],
      ['#"Abc@12345678901"(1)', 'Abc@12345678901'],
      [`#"${'a'.repeat(101)}@1"(1)`, `${'a'.repeat(101)}@1`]
    ]) {
      const value = program(literal);
      const error = thrownBy(() => Fvj1Stringifier.stringify(value));
      expect(error).toBeInstanceOf(FabrivalRuntimeError);
      expect(error.message).toBe(`Cannot write the instance tag \`${tag}\` as FVJ1.`);
    }
  });

  test('throws a runtime error writing a hash whose tag is not a tag', () => {
    for (const [literal, tag] of [
      ['#0b64 ["a b": AQ]', 'a b'], ['#0b64 ["": AQ]', ''],
      ['#0b64 [a.b: AQ]', 'a.b'], ['#0b64 ["x-y": AQ]', 'x-y']
    ]) {
      const value = program(literal);
      const error = thrownBy(() => Fvj1Stringifier.stringify(value));
      expect(error).toBeInstanceOf(FabrivalRuntimeError);
      expect(error.message).toBe(`Cannot write the hash tag \`${tag}\` as FVJ1.`);
    }
  });

  test('throws a runtime error writing an instance whose tag is a standard type', () => {
    const error = thrownBy(() => Fvj1Stringifier.stringify(Fval1Parser.parseOne('#Bytes@1("AQ")')));
    expect(error).toBeInstanceOf(FabrivalRuntimeError);
    expect(error.message).toBe('Instance tag `Bytes@1` is an FVJ1 standard type.');
  });

  test('requires a value', () => {
    expect(() => Fvj1Stringifier.stringify('x')).toThrow(FabrivalArgumentError);
  });

  test('throws a runtime error writing a `globals`, by its tag, alone or inside a value', () => {
    const globals = FabricGlobals.from({ env: {}, argv: ['fvi'], args: [] });

    for (const value of [globals, new FabricArray([globals])]) {
      const error = thrownBy(() => Fvj1Stringifier.stringify(value));
      expect(error).toBeInstanceOf(FabrivalRuntimeError);
      expect(error.message).toBe('Cannot write the instance tag `core.Globals` as FVJ1.');
    }
  });
});

describe('Fvj1Parser.parseOne()', () => {
  test.each`
    text                                              | literal
    ${'fvj1:42'}                                      | ${'42.'}
    ${'fvj1:{"/BigInt@1":"Kg"}'}                      | ${'42'}
    ${'fvj1:{"/SpecialNumber@1":"+Infinity"}'}        | ${'infinity'}
    ${'fvj1:"\\ud83c\\udf89\\u0041\\/"'}              | ${'"🎉A/"'}
    ${'fvj1:[1,{"/hole":1},{"/hole":2},"x"]'}         | ${'[1., void * 3, "x"]'}
    ${'fvj1:{"/object":{"/a":{"/Bytes@1":"AQ"}}}'}    | ${'{ "/a": #0x [01] }'}
    ${'fvj1:{"/quote":{"/Bytes@1":"AQ"}}'}            | ${'{ "/Bytes@1": "AQ" }'}
    ${'fvj1:{"/Future@2":{"x":null}}'}                | ${'#Future@2 { x: null }'}
    ${'fvj1:{"/Bytes@1":"AQ=="}'}                     | ${'#0x [01]'}
    ${'fvj1:{"/Bytes@1":"AQI="}'}                     | ${'#0x [0102]'}
    ${'fvj1:{"/object":{"/a":{"/quote":{"/b":1}}}}'}  | ${'{ "/a": { "/b": 1. } }'}
    ${'fvj1:{"/quote":{"/object":{"/x":1}}}'}         | ${'{ "/object": { "/x": 1. } }'}
    ${'fvj1:{"/object":{}}'}                          | ${'{}'}
    ${'fvj1:{"/quote":{"/Undefined@1":null}}'}        | ${'{ "/Undefined@1": null }'}
    ${'fvj1:{"/Link@1":{"/object":{"/Bytes@1":{"/BigInt@1":"AQ"}}}}'} | ${'#Link@1 { "/Bytes@1": 1 }'}
    ${'fvj1:{"/Error@1":{"message":"m","type":"TypeError"}}'} | ${'#Error@1 { message: "m", type: "TypeError" }'}
    ${'  fvj1:  [ 1 ]  '}                             | ${'[1.]'}
    ${'fvj1:{"/EpochNsec@2":"AA"}'}                   | ${'#EpochNsec@2("AA")'}
    ${'fvj1:{"/widget@1":1}'}                         | ${'#widget@1(1.)'}
    ${'fvj1:{"/quote@1":{"a":1}}'}                    | ${'#quote@1 { a: 1. }'}
    ${'fvj1:{"/Sys.Boop@1":1}'}                       | ${'#Sys.Boop@1(1.)'}
    ${'fvj1:{"/Link@1":{"/x@1":1}}'}                  | ${'#Link@1(#x@1(1.))'}
    ${'fvj1:{"/Hash@1":{"hash":"AA","tag":"sha256"}}'} | ${'#0b64 [sha256: AA]'}
  `('reads $text as $literal', ({ text, literal }) => {
    const value = Fvj1Parser.parseOne(text);
    expect(compact(value)).toBe(compact(Fval1Parser.parseOne(literal)));
    expect(value.equals(Fval1Parser.parseOne(literal))).toBe(true);
  });

  test('reads from a chunked source identically', () => {
    const text = 'fvj1:[{"/Hash@1":{"hash":"AAECAwQFBgcI","tag":"fid"}},{"/hole":3},100000,"a\\u0001"]';
    const whole = Fvj1Parser.parseOne(text);
    const chunked = Fvj1Parser.parseOne(chunky(text));

    expect(chunked.equals(whole)).toBe(true);
    expect(Fvj1Stringifier.stringify(chunked)).toBe(text);
  });

  test.each`
    text                                       | message
    ${'42'}                                    | ${'1:1: Expected the `fvj1:` prefix.'}
    ${'fvj1:-0'}                               | ${'1:6: Negative zero is written only as `SpecialNumber@1`.'}
    ${'fvj1:1e400'}                            | ${'1:6: Number out of range: `1e400`.'}
    ${'fvj1:{"a":1,"a":2}'}                    | ${'1:13: Duplicate key: `a`.'}
    ${'fvj1:{"/":1}'}                          | ${'1:7: Reserved key `/` names no tag.'}
    ${'fvj1:{"/Bytes@1\\n":1}'}                | ${'1:7: Reserved key `/Bytes@1\\n` is not a type tag.'}
    ${'fvj1:{"/hole":1}'}                      | ${'1:7: `/hole` is allowed only as an array element.'}
    ${'fvj1:[{"/hole":0}]'}                    | ${'1:16: `/hole` must be a positive integer.'}
    ${'fvj1:[{"/hole":4294967296}]'}           | ${'1:16: Array too long: more than 4294967295 elements.'}
    ${'fvj1:[1,{"/hole":4294967295}]'}         | ${'1:18: Array too long: more than 4294967295 elements.'}
    ${'fvj1:{"/Undefined@1":1}'}               | ${'1:22: Bad state for `Undefined@1`: expected `null`.'}
    ${'fvj1:{"/BigInt@1":"AAA"}'}              | ${'1:19: Bad state for `BigInt@1`: integer bytes are not minimal.'}
    ${'fvj1:{"/BigInt@1":"__8"}'}              | ${'1:19: Bad state for `BigInt@1`: integer bytes are not minimal.'}
    ${'fvj1:{"/BigInt@1":"AH8"}'}              | ${'1:19: Bad state for `BigInt@1`: integer bytes are not minimal.'}
    ${'fvj1:{"/BigInt@1":"_4A"}'}              | ${'1:19: Bad state for `BigInt@1`: integer bytes are not minimal.'}
    ${'fvj1:{"/EpochDay@1":"__8"}'}            | ${'1:21: Bad state for `EpochDay@1`: integer bytes are not minimal.'}
    ${'fvj1:{"/DurationNsec@1":"AH8"}'}        | ${'1:25: Bad state for `DurationNsec@1`: integer bytes are not minimal.'}
    ${'fvj1:{"/Bytes@1":"AQ="}'}               | ${'1:18: Bad state for `Bytes@1`: Invalid base64url padding.'}
    ${'fvj1:{"/Bytes@1":"AA="}'}               | ${'1:18: Bad state for `Bytes@1`: Invalid base64url padding.'}
    ${'fvj1:{"/Bytes@1":"AAA=="}'}             | ${'1:18: Bad state for `Bytes@1`: Invalid base64url padding.'}
    ${'fvj1:{"/Bytes@1":"AAAA="}'}             | ${'1:18: Bad state for `Bytes@1`: Invalid base64url padding.'}
    ${'fvj1:{"/Bytes@1":"=="}'}                | ${'1:18: Bad state for `Bytes@1`: Invalid base64url padding.'}
    ${'fvj1:{"/Bytes@1":"AQ I"}'}              | ${'1:18: Bad state for `Bytes@1`: Invalid base64url character: ` `.'}
    ${'fvj1:{"/Bytes@1":"AR"}'}                | ${'1:18: Bad state for `Bytes@1`: Non-canonical base64url: leftover bits are not zero.'}
    ${'fvj1:[{"/hole":-1}]'}                   | ${'1:16: `/hole` must be a positive integer.'}
    ${'fvj1:{"/sys..Boop@1":1}'}               | ${'1:7: Reserved key `/sys..Boop@1` is not a type tag.'}
    ${'fvj1:{"/sys.Boop":1}'}                  | ${'1:7: Reserved key `/sys.Boop` is not a type tag.'}
    ${'fvj1:{"/widget":1}'}                    | ${'1:7: Reserved key `/widget` is not a type tag.'}
    ${'fvj1:{"/fid1":1}'}                      | ${'1:7: Reserved key `/fid1` is not a type tag.'}
    ${'fvj1:{"/EpochNsec":"AA"}'}              | ${'1:7: Reserved key `/EpochNsec` is not a type tag.'}
    ${'fvj1:{"/Hash@1":{"hash":"AA","tag":"a b"}}'} | ${'1:36: Bad state for `Hash@1`: `tag` is outside the tag syntax.'}
    ${'fvj1:{"/Hash@1":{"hash":"AA","tag":""}}'} | ${'1:36: Bad state for `Hash@1`: `tag` is outside the tag syntax.'}
    ${'fvj1:{"/Hash@1":{"hash":"AA","tag":"a.b"}}'} | ${'1:36: Bad state for `Hash@1`: `tag` is outside the tag syntax.'}
    ${'fvj1:{"/SpecialNumber@1":0}'}           | ${'1:26: Bad state for `SpecialNumber@1`: expected a string.'}
    ${'fvj1:{"/RegExp@1":"a"}'}                | ${'1:19: Bad state for `RegExp@1`: expected an object.'}
    ${'fvj1:{"/RegExp@1":{"flags":"","source":"a"}}'} | ${'1:19: Bad state for `RegExp@1`: missing property `flavor`.'}
    ${'fvj1:{"/RegExp@1":{"flags":"","flavor":1,"source":"a"}}'} | ${'1:40: Bad state for `RegExp@1`: `flavor` must be a string.'}
    ${'fvj1:{"/Unavailable@1":{"errorKind":"network","errorMessage":null,"reason":"error"}}'} | ${'1:62: Bad state for `Unavailable@1`: `errorMessage` must be a string.'}
    ${'fvj1:{"/Unavailable@1":{"errorMessage":"m","reason":"pending"}}'} | ${'1:24: Bad state for `Unavailable@1`: Unavailable reason `pending` does not take an error message.'}
    ${'fvj1:{"/object":{"a":1},"b":2}'}        | ${'1:7: Reserved key `/object` must be the only key of its object.'}
    ${'fvj1:{"/Link@1":{"/x.y":1}}'}           | ${'1:18: Reserved key `/x.y` is not a type tag.'}
    ${'fvj1:{"/Link@1":{"/x":1}}'}             | ${'1:18: Reserved key `/x` is not a type tag.'}
    ${'fvj1:{"/Abc@0":1}'}                     | ${'1:7: Reserved key `/Abc@0` is not a type tag.'}
    ${'fvj1:{"/Abc@12345678901":1}'}           | ${'1:7: Reserved key `/Abc@12345678901` is not a type tag.'}
    ${'fvj1:{"/a.a.a.a.a.a.a.a.a.a.a@1":1}'}   | ${'1:7: Reserved key `/a.a.a.a.a.a.a.a.a.a.a@1` is not a type tag.'}
    ${'fvj1:{"/Hash@1":{"hash":"AA","tag":"a@12345678901"}}'} | ${'1:36: Bad state for `Hash@1`: `tag` is outside the tag syntax.'}
    ${'fvj1:"a\\u00"'}                         | ${'1:8: Invalid `\\u` escape; four hex digits must follow.'}
    ${'fvj1:"a\\tb"'}                          | ${'1:8: Control character in a string must be escaped.'}
    ${'fvj1:1 2'}                              | ${'1:8: Unexpected token `2`; expected end of input after the value.'}
    ${'fvj1:'}                                 | ${'1:6: Expected a value.'}
  `('throws a syntax error for $text', ({ text, message }) => {
    const unescaped = text.replace('\\t', '\t');
    const error = thrownBy(() => Fvj1Parser.parseOne(unescaped));
    expect(error).toBeInstanceOf(FabrivalSyntaxError);
    expect(error.message).toBe(message);
  });

  test('carries the source path into locations', () => {
    const error = thrownBy(() => Fvj1Parser.parseOne('42', 'in.txt'));
    expect(error.message).toBe('in.txt:1:1: Expected the `fvj1:` prefix.');
  });
});

describe('Fvj1Parser.parseStream()', () => {
  test('yields each value in order, with whitespace or nothing between', () => {
    const values = [...Fvj1Parser.parseStream('fvj1:1 fvj1:[2]fvj1:"x"\nfvj1:{"/Symbol@1":"s"}')];
    expect(values.map(compact)).toStrictEqual(['1.', '[2.]', '"x"', '@s']);
  });

  test('yields nothing for whitespace only', () => {
    expect([...Fvj1Parser.parseStream('  \n ')]).toStrictEqual([]);
  });

  test('throws at the bad value after yielding the good ones', () => {
    const iterator = Fvj1Parser.parseStream('fvj1:1 fvj1:{');
    expect(compact(iterator.next().value)).toBe('1.');
    expect(() => iterator.next()).toThrow(FabrivalSyntaxError);
  });

  test('yields each value before reading past the line that ends it', () => {
    const lines = [
      'fvj1:1\n', 'fvj1:[2, "x"]\n', 'fvj1:{"/Symbol@1":"s"}\n',
      'fvj1:{"a": {"/BigInt@1":"AQ"}}\n'
    ];
    const source   = lineSource(lines);
    const iterator = Fvj1Parser.parseStream(source.chunks);

    for (const [i, line] of lines.entries()) {
      const { value, done } = iterator.next();

      expect(done).toBe(false);
      expect(compact(value)).toBe(compact(Fvj1Parser.parseOne(line)));
      expect(source.pulled()).toBe(i + 1);
    }

    expect(iterator.next().done).toBe(true);
  });
});

describe('canonical text pins', () => {
  // The texts here are pinned value by value, apart from the conformance
  // fixtures, so that a fragment check in the conformance suite (which
  // compares the writer's output with a fixture text) rests on a writer
  // validated independently.
  test.each`
    literal                                                | text
    ${'false'}                                             | ${'fvj1:false'}
    ${'""'}                                                | ${'fvj1:""'}
    ${'[]'}                                                | ${'fvj1:[]'}
    ${'{}'}                                                | ${'fvj1:{}'}
    ${'#0x[]'}                                            | ${'fvj1:{"/Bytes@1":""}'}
    ${'+infinity'}                                         | ${'fvj1:{"/SpecialNumber@1":"+Infinity"}'}
    ${'0.'}                                                | ${'fvj1:0'}
    ${'100.'}                                              | ${'fvj1:100'}
    ${'0.000001'}                                          | ${'fvj1:0.000001'}
    ${'1e-7'}                                              | ${'fvj1:1e-7'}
    ${'1.5e-7'}                                            | ${'fvj1:1.5e-7'}
    ${'1e20'}                                              | ${'fvj1:100000000000000000000'}
    ${'1.25e21'}                                           | ${'fvj1:1.25e+21'}
    ${'5e-324'}                                            | ${'fvj1:5e-324'}
    ${'0.30000000000000004'}                               | ${'fvj1:0.30000000000000004'}
    ${'-1.'}                                               | ${'fvj1:-1'}
    ${'1'}                                                 | ${'fvj1:{"/BigInt@1":"AQ"}'}
    ${'-1'}                                                | ${'fvj1:{"/BigInt@1":"_w"}'}
    ${'-128'}                                              | ${'fvj1:{"/BigInt@1":"gA"}'}
    ${'"\\u{8}\\u{c}\\u{1b}"'}                             | ${'fvj1:"\\b\\f\\u001b"'}
    ${'"\\u{7f}\\u{2028}\\u{2029}/"'}                      | ${'fvj1:"\u{7f}\u{2028}\u{2029}/"'}
    ${'"\u{1f389}\u{dabc}"'}                             | ${'fvj1:"\u{1f389}\\udabc"'}
    ${'@""'}                                               | ${'fvj1:{"/Symbol@1":""}'}
    ${'#0b64 [widget: AQ]'}                                  | ${'fvj1:{"/Hash@1":{"hash":"AQ","tag":"widget"}}'}
    ${'##epochNsec(1700)'}                             | ${'fvj1:{"/EpochNsec@1":"BqQ"}'}
    ${'##epochNsec(-1)'}                               | ${'fvj1:{"/EpochNsec@1":"_w"}'}
    ${'##durationNsec(0)'}                             | ${'fvj1:{"/DurationNsec@1":"AA"}'}
    ${'##durationDay(255)'}                            | ${'fvj1:{"/DurationDay@1":"AP8"}'}
    ${'##keyPair { algorithm: "Ed25519", publicKey: #0x [01], privateKey: #0x [02] }'} | ${'fvj1:{"/KeyPair@1":{"algorithm":"Ed25519","privateKey":"Ag","publicKey":"AQ"}}'}
    ${'##regExp { source: "a+b", flags: "i", flavor: "es2025" }'} | ${'fvj1:{"/RegExp@1":{"flags":"i","flavor":"es2025","source":"a+b"}}'}
    ${'##unavailable { reason: "pending" }'}          | ${'fvj1:{"/Unavailable@1":{"reason":"pending"}}'}
    ${'##unavailable { reason: "error", errorKind: "network" }'} | ${'fvj1:{"/Unavailable@1":{"errorKind":"network","reason":"error"}}'}
    ${'##unavailable { reason: "error", errorKind: "decode", errorMessage: "m" }'} | ${'fvj1:{"/Unavailable@1":{"errorKind":"decode","errorMessage":"m","reason":"error"}}'}
    ${'[void]'}                                            | ${'fvj1:[{"/hole":1}]'}
    ${'[1., void * 3]'}                                    | ${'fvj1:[1,{"/hole":3}]'}
    ${'[void, 1., void, void, 2.]'}                        | ${'fvj1:[{"/hole":1},1,{"/hole":2},2]'}
    ${'{ "/": 1. }'}                                       | ${'fvj1:{"/quote":{"/":1}}'}
    ${'{ "/a": { "/b": 1. } }'}                            | ${'fvj1:{"/quote":{"/a":{"/b":1}}}'}
    ${'{ "/a": { "/b": 1 } }'}                             | ${'fvj1:{"/object":{"/a":{"/object":{"/b":{"/BigInt@1":"AQ"}}}}}'}
    ${'{ "/a": [void] }'}                                  | ${'fvj1:{"/object":{"/a":[{"/hole":1}]}}'}
    ${'{ "/a": undefined }'}                               | ${'fvj1:{"/object":{"/a":{"/Undefined@1":null}}}'}
    ${'{ "/a": nan }'}                                     | ${'fvj1:{"/object":{"/a":{"/SpecialNumber@1":"NaN"}}}'}
    ${'{ "/a": { "/b": 1. }, c: undefined }'}              | ${'fvj1:{"/object":{"/a":{"/quote":{"/b":1}},"c":{"/Undefined@1":null}}}'}
    ${'{ b: 1., "10": 2., "2": 3., a: 4. }'}               | ${'fvj1:{"10":2,"2":3,"a":4,"b":1}'}
    ${'{ "\u{e9}": 1., "e\u{301}": 2., "\u{1f600}": 3., "\u{ffff}": 4. }'} | ${'fvj1:{"e\u{301}":2,"\u{e9}":1,"\u{ffff}":4,"\u{1f600}":3}'}
    ${'#Future@2 { x: #0x [01] }'}                      | ${'fvj1:{"/Future@2":{"x":{"/Bytes@1":"AQ"}}}'}
    ${'#Abc123@1234(null)'}                                | ${'fvj1:{"/Abc123@1234":null}'}
  `('writes $literal as $text', ({ literal, text }) => {
    expect(Fvj1Stringifier.stringify(program(literal))).toBe(text);
  });
});

describe('round trips', () => {
  test('every type survives writing and reading back', () => {
    const literals = [
      'null', 'true', '1.5', '7', 'undefined', '@s', '"text"', '#0x [00ff]',
      '#0b64 [h: AQ]', '##epochNsec(-5)', '##epochDay(1)',
      '##durationNsec(0)', '##durationDay(99)',
      '##keyPair { algorithm: "a", publicKey: #0x [01], privateKey: #0x [02] }',
      '##regExp { source: "x", flags: "g", flavor: "es2025" }',
      '##unavailable { reason: "error", errorKind: "sync", errorMessage: "m" }',
      '[1, void * 2, [2.]]', '{ a: { b: [] } }', '{ "/q": [1.] }', '{ "/o": [1] }',
      '#Tag@7 { "/x": undefined }'
    ];

    for (const literal of literals) {
      const value = Fval1Parser.parseOne(literal);
      const back  = Fvj1Parser.parseOne(Fvj1Stringifier.stringify(value));
      expect(back.equals(value)).toBe(true);
    }
  });

  test('`bytes`, hashes, and key pairs of every size survive each form of FVAL1 and FVJ1', () => {
    // No bytes, sizes on both sides of a kilobyte, and one that FVAL1 writes
    // as many lines when indented.
    for (const length of [0, 1, 1023, 1024, 1025, 70_000]) {
      const payload = Uint8Array.from(
        { length }, (_unused, i) => (i * 7) ^ (i >> 8));
      const bytes   = new FabricBytes(payload);
      const values  = [
        bytes,
        new FabricHash(new FabricSymbol('t'), bytes),
        new FabricKeyPair('a', bytes, new FabricBytes(payload.reverse()))
      ];

      for (const value of values) {
        const texts = [
          Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT),
          Fval1Stringifier.stringify(value, Fval1Stringifier.SIMPLE_INDENTED)
        ];
        const fvj1  = Fvj1Stringifier.stringify(value);

        for (const text of texts) {
          const back = Fval1Parser.parseOne(text);
          expect(back.equals(value)).toBe(true);
          expect(Fvj1Stringifier.stringify(back)).toBe(fvj1);
        }

        const back = Fvj1Parser.parseOne(fvj1);
        expect(back.equals(value)).toBe(true);
        expect(Fval1Stringifier.stringify(back, Fval1Stringifier.COMPACT))
          .toBe(texts[0]);
      }

      const base64 = `#0b64[${Base64Url.encode(bytes.value)}]`;
      expect(Fval1Parser.parseOne(base64).equals(bytes)).toBe(true);
    }
  });

  test('a hash of no bytes decodes and encodes', () => {
    const text  = 'fvj1:{"/Hash@1":{"hash":"","tag":"fid1"}}';
    const value = Fvj1Parser.parseOne(text);
    const empty = new FabricHash(
      new FabricSymbol('fid1'), new FabricBytes(new Uint8Array(0)));

    expect(value.equals(empty)).toBe(true);
    expect(Fvj1Stringifier.stringify(value)).toBe(text);
    expect(Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT))
      .toBe('#0b64[fid1:]');
  });

  test('a hash tag decodes to a symbol and encodes as its string', () => {
    const text  = 'fvj1:{"/Hash@1":{"hash":"AQ","tag":"fid1"}}';
    const value = Fvj1Parser.parseOne(text);

    expect(value).toBeInstanceOf(FabricHash);
    expect(value.tag).toBeInstanceOf(FabricSymbol);
    expect(value.tag.string).toBe('fid1');
    expect(Fvj1Stringifier.stringify(value)).toBe(text);
  });

  test('an unknown tag with prefixes round-trips as an instance', () => {
    const value = Fvj1Parser.parseOne('fvj1:{"/sys.beep.Boop@1":{"x":1}}');
    expect(value).toBeInstanceOf(FabricInstance);
    expect(value.equals(Fval1Parser.parseOne('#sys.beep.Boop@1 { x: 1. }'))).toBe(true);
    expect(Fvj1Stringifier.stringify(value)).toBe('fvj1:{"/sys.beep.Boop@1":{"x":1}}');
  });

  test('an unknown tag round-trips as an instance', () => {
    const value = Fvj1Parser.parseOne('fvj1:{"/Example@1":"state"}');
    expect(value).toBeInstanceOf(FabricInstance);
    expect(value.tag).toBeInstanceOf(FabricSymbol);
    expect(value.tag.string).toBe('Example@1');
    expect(value.payload).toBeInstanceOf(FabricString);
    expect(Fvj1Stringifier.stringify(value)).toBe('fvj1:{"/Example@1":"state"}');
  });

  test('a pattern under any flavor is stored, not constructed', () => {
    const texts = [
      'fvj1:{"/RegExp@1":{"flags":"","flavor":"es2025","source":"("}}',
      'fvj1:{"/RegExp@1":{"flags":"z","flavor":"es2025","source":"a"}}'
    ];

    for (const text of texts) {
      expect(Fvj1Stringifier.stringify(Fvj1Parser.parseOne(text))).toBe(text);
    }
  });

  test('a JSON number reads as a float, not an integer', () => {
    const value = Fvj1Parser.parseOne('fvj1:5');
    expect(value.typeName).toBe('float');
    expect(Fvj1Parser.parseOne('fvj1:{"/BigInt@1":"BQ"}')).toBeInstanceOf(FabricInteger);
  });
});

describe('Fvj1Stringifier.spans()', () => {
  const kindsOf = (text) => Fvj1Stringifier
    .spans(Fval1Parser.parseOne(text))
    .map((s) => `${s.kind.name}:${s.text}`);

  test('is what stringify() joins, frozen, with no newline in any span', () => {
    const value = Fval1Parser.parseOne('[1, "a\\nb", { "/x": 1 }, #T@1 []]');
    const spans = Fvj1Stringifier.spans(value);

    expect(Object.isFrozen(spans)).toBe(true);
    expect(spans.every((s) => s instanceof Span)).toBe(true);
    expect(Span.textOf(spans)).toBe(Fvj1Stringifier.stringify(value));
    expect(spans.every((s) => !s.text.includes('\n'))).toBe(true);
    expect(spans[0].kind).toBe(SpanKind.PREFIX);
  });

  test('gives each piece its kind', () => {
    expect(kindsOf('[1, 2.5, "s", true, null, undefined, @sym, nan]')).toStrictEqual([
      'prefix:fvj1:', 'delimiter:[',
      'delimiter:{', 'type:"/BigInt@1"', 'punctuation::', 'bytes:"AQ"', 'delimiter:}',
      'punctuation:,', 'float:2.5', 'punctuation:,', 'string:"s"', 'punctuation:,',
      'boolean:true', 'punctuation:,', 'null:null', 'punctuation:,',
      'delimiter:{', 'type:"/Undefined@1"', 'punctuation::', 'null:null', 'delimiter:}',
      'punctuation:,',
      'delimiter:{', 'type:"/Symbol@1"', 'punctuation::', 'symbol:"sym"', 'delimiter:}',
      'punctuation:,',
      'delimiter:{', 'type:"/SpecialNumber@1"', 'punctuation::', 'float:"NaN"', 'delimiter:}',
      'delimiter:]'
    ]);
    expect(kindsOf('{ a: #0b64 [fid1: AQID], "/q": [void, void] }')).toStrictEqual([
      'prefix:fvj1:',
      'delimiter:{', 'type:"/object"', 'punctuation::',
      'delimiter:{', 'key:"/q"', 'punctuation::',
      'delimiter:[', 'delimiter:{', 'type:"/hole"', 'punctuation::', 'integer:2', 'delimiter:}', 'delimiter:]',
      'punctuation:,', 'key:"a"', 'punctuation::',
      'delimiter:{', 'type:"/Hash@1"', 'punctuation::',
      'delimiter:{', 'key:"hash"', 'punctuation::', 'bytes:"AQID"', 'punctuation:,',
      'key:"tag"', 'punctuation::', 'type:"fid1"', 'delimiter:}', 'delimiter:}',
      'delimiter:}', 'delimiter:}'
    ]);
    expect(kindsOf('{ "/q": 1. }')).toStrictEqual([
      'prefix:fvj1:',
      'delimiter:{', 'type:"/quote"', 'punctuation::',
      'delimiter:{', 'key:"/q"', 'punctuation::', 'float:1', 'delimiter:}',
      'delimiter:}'
    ]);
  });
});

describe('Fvj1Parser\'s `errors` read option', () => {
  test('minimal: decoding errors have the bare message, with the value index', () => {
    const text = 'fvj1:1\nfvj1:{"/Bytes@1": 5}';

    for (const errors of ['located', 'minimal']) {
      const values = [];
      /** @type {*} */
      let   caught = null;

      try {
        for (const value of Fvj1Parser.parseStream(text, 'f', { errors })) {
          values.push(value);
        }
      } catch (e) {
        caught = e;
      }

      expect(values.length).toBe(1);
      expect(caught).toBeInstanceOf(FabrivalSyntaxError);
      expect(caught.valueIndex).toBe(1);
      expect(caught.message).toBe((errors === 'located')
        ? 'f:2:19: Bad state for `Bytes@1`: expected a string.'
        : 'Bad state for `Bytes@1`: expected a string.');
    }
  });
});

describe('Fvj1Parser nesting depth', () => {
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

  const KEY_PAIR =
    '{"/KeyPair@1":{"algorithm":"A","privateKey":"Ag","publicKey":"AQ"}}';

  // Each row's `open` is `levels` levels of the value. `fval1` is the same
  // value's FVAL1 text at the limit, to compare with.
  test.each`
    label                                   | open                   | inner          | close   | levels | fval1
    ${'arrays'}                             | ${'['}                 | ${''}          | ${']'}  | ${1}   | ${(n) => nest('[', '', ']', n)}
    ${'records'}                            | ${'{"a":'}             | ${'1'}         | ${'}'}  | ${1}   | ${(n) => nest('{a:', '1.0', '}', n)}
    ${'records escaped with `/object`'}     | ${'{"/object":{"/a":'} | ${'1'}         | ${'}}'} | ${1}   | ${(n) => nest('{"/a":', '1.0', '}', n)}
    ${'instances, scalar state'}            | ${'{"/T@1":'}          | ${'1'}         | ${'}'}  | ${1}   | ${(n) => nest('#T@1(', '1.0', ')', n)}
    ${'instances, array state'}             | ${'{"/T@1":['}         | ${''}          | ${']}'} | ${2}   | ${(n) => nest('#T@1[', '', ']', n)}
    ${'arrays with a hole'}                 | ${'[{"/hole":1},'}     | ${'1'}         | ${']'}  | ${1}   | ${(n) => nest('[void,', '1.0', ']', n)}
  `('$label: read at the limit, and a syntax error one level past it where its text starts, whole or in chunks', ({ open, inner, close, levels, fval1 }) => {
    const count   = MAX / levels;
    const atLimit = `fvj1:${nest(open, inner, close, count)}`;
    const past    = `fvj1:${nest(open, inner, close, count + 1)}`;
    const message = tooDeepAt(5 + (count * open.length) + 1);
    const value   = Fval1Parser.parseOne(fval1(count));

    expect(Fvj1Parser.parseOne(atLimit).equals(value)).toBe(true);
    expect(Fvj1Parser.parseOne(chunky(atLimit)).equals(value)).toBe(true);
    expect(() => Fvj1Parser.parseOne(past)).toThrow(message);
    expect(() => Fvj1Parser.parseOne(chunky(past))).toThrow(message);
  });

  test('counts the levels inside `/quote`, and the escape itself as none', () => {
    const atLimit = `fvj1:{"/quote":${nest('{"/a":', '1', '}', MAX)}}`;
    const past    = `fvj1:{"/quote":${nest('[', '', ']', MAX + 1)}}`;

    expect(Fvj1Parser.parseOne(atLimit)
      .equals(Fval1Parser.parseOne(nest('{"/a":', '1.0', '}', MAX))))
      .toBe(true);
    expect(() => Fvj1Parser.parseOne(past)).toThrow(tooDeepAt(15 + MAX + 1));
  });

  test('counts value levels, not JSON levels: a value at the limit may take twice as many JSON levels, and a standard type at the bottom two more', () => {
    const json = nest('{"/object":{"/a":', KEY_PAIR, '}}', MAX);
    const fval = nest('{"/a":',
      '##keyPair{algorithm:"A",privateKey:#0x[02],publicKey:#0x[01]}',
      '}', MAX);

    expect(Fvj1Parser.parseOne(`fvj1:${json}`)
      .equals(Fval1Parser.parseOne(fval))).toBe(true);
    expect(() => JsonParser.parseOne(json))
      .toThrow(tooDeepAt(((MAX / 2) * 17) + 1));
  });

  test('throws a syntax error for JSON nested past what any value within the limit takes', () => {
    // The JSON layer stops first here; the error is the same.
    for (const [open, inner, close] of [['[', '', ']'], ['{"/object":{"/a":', '1', '}}'], ['{"/T@1":', '1', '}']]) {
      expect(() => Fvj1Parser.parseOne(`fvj1:${nest(open, inner, close, 100_000)}`))
        .toThrow(/^1:\d+: Nesting too deep: more than 512 levels\.$/);
    }
  });

  test('closes levels as it goes: siblings each reach the limit', () => {
    // Within the record, each value reaches the limit.
    const sibling = nest('[', '', ']', MAX - 1);
    const shorter = nest('[', '', ']', MAX - 2);
    const text    =
      `fvj1:{"a":${sibling},"b":{"/T@1":${shorter}},"c":[${shorter}]}`;

    expect(Fvj1Stringifier.stringify(Fvj1Parser.parseOne(text))).toBe(text);
    expect(() => Fvj1Parser.parseOne(`fvj1:[${sibling},${nest('[', '', ']', MAX)}]`))
      .toThrow(tooDeepAt(5 + sibling.length + 2 + MAX));
  });

  test('with minimal errors, throws a syntax error with the bare message', () => {
    const error = thrownBy(() => Fvj1Parser.parseOne(
      `fvj1:${nest('[', '', ']', MAX + 1)}`, 'f', { errors: 'minimal' }));

    expect(error).toBeInstanceOf(FabrivalSyntaxError);
    expect(error.message).toBe(`Nesting too deep: more than ${MAX} levels.`);
    expect([error.line, error.column]).toStrictEqual([null, null]);
  });

  test('counts each value of a series afresh', () => {
    const atLimit = `fvj1:${nest('[', '', ']', MAX)}`;

    expect([...Fvj1Parser.parseStream(`${atLimit}\n${atLimit}`)].length).toBe(2);
    expect(() => [...Fvj1Parser.parseStream(`${atLimit}\nfvj1:${nest('[', '', ']', MAX + 1)}`)])
      .toThrow(`2:${5 + MAX + 1}: Nesting too deep: more than ${MAX} levels.`);
  });
});

describe('Fvj1Stringifier nesting depth', () => {
  const MAX      = FormatLimits.MAX_DEPTH;
  const TOO_DEEP = `Cannot write the value: nesting too deep: more than ${MAX} levels.`;
  const TAG      = new FabricSymbol('T@1');

  /**
   * Wraps a value in a number of levels, each made by a function.
   *
   * @param {(v: *) => *} make Makes one level around a value.
   * @param {*} inner The value at the bottom.
   * @param {number} count How many levels.
   * @returns {*} The value.
   */
  const nest = (make, inner, count) => {
    let value = inner;

    for (let i = 0; i < count; i++) {
      value = make(value);
    }

    return value;
  };

  const ONE      = new FabricFloat(1);
  const array    = (v) => new FabricArray([v]);
  const record   = (v) => new FabricRecord([['a', v]]);
  const escaped  = (v) => new FabricRecord([['/a', v]]);
  const instance = (v) => new FabricInstance(TAG, v);
  const keyPair  = new FabricKeyPair('A',
    new FabricBytes(new Uint8Array([1])), new FabricBytes(new Uint8Array([2])));

  // Each row's `make` is `levels` levels. Records with a `/` key and no
  // tagged value inside are written under `/quote`; with a tagged value
  // inside, under `/object`.
  test.each`
    label                                  | make                          | inner      | levels
    ${'arrays'}                            | ${array}                      | ${ONE}     | ${1}
    ${'records'}                           | ${record}                     | ${ONE}     | ${1}
    ${'records written under `/quote`'}    | ${escaped}                    | ${ONE}     | ${1}
    ${'records written under `/object`'}   | ${escaped}                    | ${keyPair} | ${1}
    ${'instances, scalar state'}           | ${instance}                   | ${ONE}     | ${1}
    ${'instances, array state'}            | ${(v) => instance(array(v))}  | ${ONE}     | ${2}
    ${'mixed, a key pair at the bottom'}   | ${(v) => record(escaped(instance(v)))} | ${keyPair} | ${3}
  `('$label: written at the limit, and a runtime error one level past it', ({ make, inner, levels }) => {
    const count   = Math.floor(MAX / levels);
    const atLimit = nest(make, inner, count);
    const past    = nest(array, atLimit, (MAX - (count * levels)) + 1);
    const text    = Fvj1Stringifier.stringify(atLimit);

    expect(Fvj1Parser.parseOne(text).equals(atLimit)).toBe(true);
    expect(Fvj1Stringifier.spans(atLimit).map((sp) => sp.text).join(''))
      .toBe(text);
    expect(() => Fvj1Stringifier.stringify(past)).toThrow(FabrivalRuntimeError);
    expect(() => Fvj1Stringifier.stringify(past)).toThrow(TOO_DEEP);
    expect(() => Fvj1Stringifier.spans(past)).toThrow(TOO_DEEP);
  });

  test('throws a runtime error for a record that would go under `/quote` and nests past the limit, whatever is inside', () => {
    // The check that the record is literal descends no further than the
    // limit either.
    expect(() => Fvj1Stringifier.stringify(nest(escaped, ONE, 100_000)))
      .toThrow(TOO_DEEP);
    expect(() => Fvj1Stringifier.stringify(
      escaped(nest(array, ONE, MAX)))).toThrow(TOO_DEEP);
  });

  test('closes levels as it goes: siblings each reach the limit', () => {
    const sibling = nest(array, ONE, MAX - 1);
    const value   = new FabricRecord([['/a', sibling], ['b', sibling]]);

    expect(Fvj1Parser.parseOne(Fvj1Stringifier.stringify(value))
      .equals(value)).toBe(true);
    expect(() => Fvj1Stringifier.stringify(
      new FabricRecord([['a', sibling], ['b', array(sibling)]])))
      .toThrow(TOO_DEEP);
  });

  test('throws a runtime error for a value far past the limit as quickly', () => {
    expect(() => Fvj1Stringifier.stringify(nest(instance, ONE, 100_000)))
      .toThrow(TOO_DEEP);
  });
});
