import { Fval1Parser } from '@this/codec-fval1';
import { Fvj1Parser, Fvj1Stringifier } from '@this/codec-fvj1';
import {
  FabricArray, FabricBlob, FabricFloat, FabricHash, FabricPickle,
  FabricRecord, FabricSymbol
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { Span, SpanKind, SpanSink, TextPassSink, TextSink } from '@this/output';
import { FormatLimits, StringUtil } from '@this/util';

/** @typedef {import('@this/flan-exec').Vat['globalEnvironment']} Environment */

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/**
 * Gets the environment the expressions here are evaluated in: a vat's
 * global environment, which binds no names, with the vat's built-in objects
 * and its intrinsics bound under their names, as a program would import
 * them (from `cap:` and `core:intrinsics`).
 *
 * @param {Vat} vat The vat.
 * @returns {Environment} The environment.
 */
const envOf = (vat) => {
  let env = vat.globalEnvironment.with('intrinsics', vat.intrinsics);

  for (const name of ['exit', 'fileSystem', 'stderr', 'stdin',
    'stdout', 'terminal']) {
    const value = vat.capabilityElseNull(name);

    if (value !== null) {
      env = env.with(name, value);
    }
  }

  return env;
};

/**
 * Parses the text of an expression and prepares it for evaluation.
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof coreVat.prepareExpression>} The prepared
 *   expression.
 */
const prepare = (text) =>
  coreVat.prepareExpression(FlanParser.parseExpression(text));

// A value as Flan reads it, which may have tags FVAL1 cannot carry.
const program = (text) =>
  prepare(text).evaluate(coreVat.globalEnvironment);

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
    ${'42.0'}                                           | ${'fvj1:42'}
    ${'0.1'}                                           | ${'fvj1:0.1'}
    ${'1e21'}                                          | ${'fvj1:1e+21'}
    ${'-0.0'}                                           | ${'fvj1:{"/SpecialNumber@1":"-0"}'}
    ${'nan'}                                           | ${'fvj1:{"/SpecialNumber@1":"NaN"}'}
    ${'-infinity'}                                     | ${'fvj1:{"/SpecialNumber@1":"-Infinity"}'}
    ${'0'}                                             | ${'fvj1:{"/BigInt@1":"AA"}'}
    ${'128'}                                           | ${'fvj1:{"/BigInt@1":"AIA"}'}
    ${'-129'}                                          | ${'fvj1:{"/BigInt@1":"_38"}'}
    ${'"a\\"b\\\\c/\\n\\u{1, 7f, d800}"'}              | ${'fvj1:"a\\"b\\\\c/\\n\\u0001\x7f\\ud800"'}
    ${'undefined'}                                     | ${'fvj1:{"/Undefined@1":null}'}
    ${'@sym'}                                          | ${'fvj1:{"/Symbol@1":"sym"}'}
    ${'#0x [ff]'}                                   | ${'fvj1:{"/Bytes@1":"_w"}'}
    ${'#base64 [t: AA]'}                            | ${'fvj1:{"/Hash@1":{"hash":"AA","tag":"t"}}'}
    ${'#quant(epochDay: 20000)'}                       | ${'fvj1:{"/EpochDay@1":"TiA"}'}
    ${'[hole, hole, 1]'}                               | ${'fvj1:[{"/hole":2},{"/BigInt@1":"AQ"}]'}
    ${'{ b: 1.0, a: 2.0 }'}                              | ${'fvj1:{"a":2,"b":1}'}
    ${'{ "/a": 1.0 }'}                                  | ${'fvj1:{"/quote":{"/a":1}}'}
    ${'{ "/a": 1 }'}                                   | ${'fvj1:{"/object":{"/a":{"/BigInt@1":"AQ"}}}'}
    ${'#Donut@2 [1.0]'}                                 | ${'fvj1:{"/Donut@2":[1]}'}
    ${'#sys.beep.Boop@1(null)'}                        | ${'fvj1:{"/sys.beep.Boop@1":null}'}
    ${'#core.Thing@1(null)'}                           | ${'fvj1:{"/core.Thing@1":null}'}
    ${'#sys.Bytes@1(null)'}                            | ${'fvj1:{"/sys.Bytes@1":null}'}
    ${'#widget@1(1.0)'}                                 | ${'fvj1:{"/widget@1":1}'}
    ${'#quote@1(1.0)'}                                  | ${'fvj1:{"/quote@1":1}'}
    ${'#bytes@1(1.0)'}                                  | ${'fvj1:{"/bytes@1":1}'}
    ${'#Sys.Boop@1(1.0)'}                               | ${'fvj1:{"/Sys.Boop@1":1}'}
    ${'#sys.boop@1(1.0)'}                               | ${'fvj1:{"/sys.boop@1":1}'}
  `('writes $literal as $text', ({ literal, text }) => {
    expect(Fvj1Stringifier.stringify(Fval1Parser.parseOne(literal))).toBe(text);
  });

  test('throws a runtime error writing a pickle whose tag is not a type tag', () => {
    for (const [literal, tag] of [
      ['#"x y"(1)', 'x y'], ['#""(1)', ''],
      ['#"widget"(1)', 'widget'], ['#"Abc"(1)', 'Abc'],
      ['#"fid1"(1)', 'fid1'], ['#"quote"(1)', 'quote'],
      ['#"object"(1)', 'object'], ['#"hole"(1)', 'hole'],
      ['#"Abc@0"(1)', 'Abc@0'], ['#com.example.Draft(1)', 'com.example.Draft'],
      ['#a.widget(1)', 'a.widget'],
      ['#sys.Boop(1)', 'sys.Boop'], ['#"sys$x.Boop@1"(1)', 'sys$x.Boop@1'],
      ['#"sys..Boop@1"(1)', 'sys..Boop@1'], ['#".Boop@1"(1)', '.Boop@1'],
      ['#"Abc@12345678901"(1)', 'Abc@12345678901'],
      [`#"${'a'.repeat(101)}@1"(1)`, `${'a'.repeat(101)}@1`]
    ]) {
      const value = program(literal);
      const error = thrownBy(() => Fvj1Stringifier.stringify(value));
      expect(error).toBeInstanceOf(FlanRuntimeError);
      expect(error.message).toBe(`Cannot write the pickle tag \`${tag}\` as FVJ1.`);
    }
  });

  test('writes a pickle or a hash whose tag has `_` in it, as any other', () => {
    for (const tag of [
      'a_b@1', '_x@1', '_@1', 'x__y@1', 'A.b_c.D_@2', '_sys.beep_x.Boop_@1',
      'sys_x.Boop@1'
    ]) {
      expect(Fvj1Stringifier.stringify(Fval1Parser.parseOne(`#${tag}(1.0)`)))
        .toBe(`fvj1:{"/${tag}":1}`);
    }

    for (const tag of ['my_hash', '_', '_x.y_@1']) {
      expect(Fvj1Stringifier.stringify(
        Fval1Parser.parseOne(`#base64[${tag}: AQ]`)))
        .toBe(`fvj1:{"/Hash@1":{"hash":"AQ","tag":"${tag}"}}`);
    }
  });

  test('throws a runtime error writing a hash whose tag is not a tag', () => {
    for (const [literal, tag] of [
      ['#base64 ["a b": AQ]', 'a b'], ['#base64 ["": AQ]', ''],
      ['#base64 [a.b: AQ]', 'a.b'], ['#base64 ["x-y": AQ]', 'x-y']
    ]) {
      const value = program(literal);
      const error = thrownBy(() => Fvj1Stringifier.stringify(value));
      expect(error).toBeInstanceOf(FlanRuntimeError);
      expect(error.message).toBe(`Cannot write the hash tag \`${tag}\` as FVJ1.`);
    }
  });

  test('throws a runtime error writing a pickle whose tag is a standard type', () => {
    const error = thrownBy(() => Fvj1Stringifier.stringify(Fval1Parser.parseOne('#Bytes@1("AQ")')));
    expect(error).toBeInstanceOf(FlanRuntimeError);
    expect(error.message).toBe('Cannot write a pickle tagged `Bytes@1` as FVJ1: the tag conflicts with an FVJ1 standard type.');
  });

  test.each`
    text                          | unit
    ${'#EpochNsec@1(1)'}          | ${'epochNsec'}
    ${'#EpochDay@1("x")'}         | ${'epochDay'}
    ${'#DurationNsec@1 [1]'}      | ${'durationNsec'}
    ${'#DurationDay@1 { x: 1 }'}  | ${'durationDay'}
  `('throws a runtime error writing a pickle under the FVJ1 tag of a standard quant unit: $text', ({ text, unit }) => {
    const value = Fval1Parser.parseOne(text);
    const tag   = value.tag.string;

    for (const v of [value, new FabricArray([value]), new FabricPickle(new FabricSymbol('T@1'), value)]) {
      const error = thrownBy(() => Fvj1Stringifier.stringify(v));
      expect(error).toBeInstanceOf(FlanRuntimeError);
      expect(error.message)
        .toBe(`Cannot write a pickle tagged \`${tag}\` as FVJ1: the tag is FVJ1's form of a \`quant\`, written \`#quant(${unit}: <int>)\`.`);
    }
  });

  test.each`
    text                               | message
    ${'#quant(epochDay: 7.0)'}          | ${'Cannot write a `quant` with the unit `epochDay` as FVJ1: expected an `Int`; got a value of class `Float`.'}
    ${'#quant(durationNsec: nan)'}     | ${'Cannot write a `quant` with the unit `durationNsec` as FVJ1: expected an `Int`; got a value of class `Float`.'}
    ${'#quant(epochDay@1: 7)'}         | ${'Cannot write a `quant` with the unit `epochDay@1` as FVJ1: FVJ1 has a form only for `epochNsec`, `epochDay`, `durationNsec`, and `durationDay`.'}
    ${'#quant(EpochDay: 7)'}           | ${'Cannot write a `quant` with the unit `EpochDay` as FVJ1: FVJ1 has a form only for `epochNsec`, `epochDay`, `durationNsec`, and `durationDay`.'}
    ${'#quant(x: 1.5)'}                | ${'Cannot write a `quant` with the unit `x` as FVJ1: FVJ1 has a form only for `epochNsec`, `epochDay`, `durationNsec`, and `durationDay`.'}
    ${'#quant("a b": 1)'}              | ${'Cannot write a `quant` with the unit `a b` as FVJ1: FVJ1 has a form only for `epochNsec`, `epochDay`, `durationNsec`, and `durationDay`.'}
  `('throws a runtime error writing a `quant` FVJ1 has no form for: $text', ({ text, message }) => {
    const value = program(text);

    for (const v of [value, new FabricArray([value]), new FabricRecord([['a', value]])]) {
      const error = thrownBy(() => Fvj1Stringifier.stringify(v));
      expect(error).toBeInstanceOf(FlanRuntimeError);
      expect(error.message).toBe(message);
    }
  });

  test.each`
    text                          | detail
    ${'#KeyPair@1(#0x[01])'}      | ${'expected a `Record`; got a value of class `Blob`.'}
    ${'#KeyPair@1 { algorithm: "A", publicKey: #0x[] }'} | ${'missing property `privateKey`.'}
    ${'#KeyPair@1 { algorithm: "", publicKey: #0x[], privateKey: #0x[] }'} | ${'`algorithm` must be non-empty.'}
    ${'#KeyPair@1 { algorithm: "A", publicKey: "AQ", privateKey: #0x[] }'} | ${'`publicKey` must be a `Blob`; got a value of class `String`.'}
    ${'#Unavailable@1 { reason: "bogus" }'} | ${'Unknown unavailable reason: `bogus`.'}
    ${'#Unavailable@1 { reason: "error" }'} | ${'Unavailable reason `error` requires an error kind.'}
    ${'#Unavailable@1 { reason: "pending", message: "m" }'} | ${'Unavailable reason `pending` does not take a message.'}
    ${'#Unavailable@1 { reason: "pending", x: 1 }'} | ${'unexpected property `x`.'}
  `('throws a runtime error writing a pickle under a standard pickle tag whose payload the tag does not take: $text', ({ text, detail }) => {
    const value = Fval1Parser.parseOne(text);
    const tag   = value.tag.string;

    for (const v of [value, new FabricArray([value]), new FabricPickle(new FabricSymbol('T@1'), value)]) {
      const error = thrownBy(() => Fvj1Stringifier.stringify(v));
      expect(error).toBeInstanceOf(FlanRuntimeError);
      expect(error.message)
        .toBe(`Cannot write a pickle tagged \`${tag}\` as FVJ1: ${detail}`);
    }
  });

  test('throws for a `blob` too long to write, before it gathers the bytes', () => {
    const blob  = new FabricBlob(new Uint8Array(100));
    const saved = FabricBlob.prototype._unsafe_borrowBuffer;

    FabricBlob.prototype._unsafe_borrowBuffer = () => {
      throw new Error('The bytes were asked for.');
    };

    try {
      StringUtil._testing_withMaxLength(100, () => {
        const error = FlanRuntimeError.cannotWriteTooLong(100);

        expect(() => Fvj1Stringifier.stringify(blob)).toThrow(error);
        expect(() => Fvj1Stringifier.stringify(
          new FabricHash(new FabricSymbol('fid1'), blob))).toThrow(error);
      });
    } finally {
      FabricBlob.prototype._unsafe_borrowBuffer = saved;
    }
  });

  test('requires a value', () => {
    // @ts-expect-error: a string for a value, on purpose
    expect(() => Fvj1Stringifier.stringify('x')).toThrow(FlanArgError);
  });

  test('throws a runtime error writing a prefixed, unversioned tag, alone or inside a value', () => {
    const globals = new FabricPickle(new FabricSymbol('com.example.Draft'),
      new FabricRecord([['name', new FabricSymbol('florp')]]));

    for (const value of [globals, new FabricArray([globals])]) {
      const error = thrownBy(() => Fvj1Stringifier.stringify(value));
      expect(error).toBeInstanceOf(FlanRuntimeError);
      expect(error.message).toBe('Cannot write the pickle tag `com.example.Draft` as FVJ1.');
    }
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
    ${'0.0'}                                                | ${'fvj1:0'}
    ${'100.0'}                                              | ${'fvj1:100'}
    ${'0.000001'}                                          | ${'fvj1:0.000001'}
    ${'1e-7'}                                              | ${'fvj1:1e-7'}
    ${'1.5e-7'}                                            | ${'fvj1:1.5e-7'}
    ${'1e20'}                                              | ${'fvj1:100000000000000000000'}
    ${'1.25e21'}                                           | ${'fvj1:1.25e+21'}
    ${'5e-324'}                                            | ${'fvj1:5e-324'}
    ${'0.30000000000000004'}                               | ${'fvj1:0.30000000000000004'}
    ${'-1.0'}                                               | ${'fvj1:-1'}
    ${'1'}                                                 | ${'fvj1:{"/BigInt@1":"AQ"}'}
    ${'-1'}                                                | ${'fvj1:{"/BigInt@1":"_w"}'}
    ${'-128'}                                              | ${'fvj1:{"/BigInt@1":"gA"}'}
    ${'"\\u{8, c, 1b}"'}                                   | ${'fvj1:"\\b\\f\\u001b"'}
    ${'"\\u{7f, 2028, 2029}/"'}                            | ${'fvj1:"\u{7f}\u{2028}\u{2029}/"'}
    ${'"\u{1f389}\u{dabc}"'}                             | ${'fvj1:"\u{1f389}\\udabc"'}
    ${'@""'}                                               | ${'fvj1:{"/Symbol@1":""}'}
    ${'#base64 [widget: AQ]'}                              | ${'fvj1:{"/Hash@1":{"hash":"AQ","tag":"widget"}}'}
    ${'#quant(epochNsec: 1700)'}                           | ${'fvj1:{"/EpochNsec@1":"BqQ"}'}
    ${'#quant(epochNsec: -1)'}                             | ${'fvj1:{"/EpochNsec@1":"_w"}'}
    ${'#quant(durationNsec: 0)'}                           | ${'fvj1:{"/DurationNsec@1":"AA"}'}
    ${'#quant(durationDay: 255)'}                          | ${'fvj1:{"/DurationDay@1":"AP8"}'}
    ${'#KeyPair@1 { algorithm: "Ed25519", publicKey: #0x [01], privateKey: #0x [02] }'} | ${'fvj1:{"/KeyPair@1":{"algorithm":"Ed25519","privateKey":{"/Bytes@1":"Ag"},"publicKey":{"/Bytes@1":"AQ"}}}'}
    ${'#Unavailable@1 { reason: "error", errorKind: "decode", message: "m" }'} | ${'fvj1:{"/Unavailable@1":{"errorKind":"decode","message":"m","reason":"error"}}'}
    ${'[hole]'}                                            | ${'fvj1:[{"/hole":1}]'}
    ${'[1.0, hole * 3]'}                                    | ${'fvj1:[1,{"/hole":3}]'}
    ${'[hole, 1.0, hole, hole, 2.0]'}                        | ${'fvj1:[{"/hole":1},1,{"/hole":2},2]'}
    ${'{ "/": 1.0 }'}                                       | ${'fvj1:{"/quote":{"/":1}}'}
    ${'{ "/a": { "/b": 1.0 } }'}                            | ${'fvj1:{"/quote":{"/a":{"/b":1}}}'}
    ${'{ "/a": { "/b": 1 } }'}                             | ${'fvj1:{"/object":{"/a":{"/object":{"/b":{"/BigInt@1":"AQ"}}}}}'}
    ${'{ "/a": [hole] }'}                                  | ${'fvj1:{"/object":{"/a":[{"/hole":1}]}}'}
    ${'{ "/a": undefined }'}                               | ${'fvj1:{"/object":{"/a":{"/Undefined@1":null}}}'}
    ${'{ "/a": nan }'}                                     | ${'fvj1:{"/object":{"/a":{"/SpecialNumber@1":"NaN"}}}'}
    ${'{ "/a": { "/b": 1.0 }, c: undefined }'}              | ${'fvj1:{"/object":{"/a":{"/quote":{"/b":1}},"c":{"/Undefined@1":null}}}'}
    ${'{ b: 1.0, "10": 2.0, "2": 3.0, a: 4.0 }'}               | ${'fvj1:{"10":2,"2":3,"a":4,"b":1}'}
    ${'{ "\u{e9}": 1.0, "e\u{301}": 2.0, "\u{1f600}": 3.0, "\u{ffff}": 4.0 }'} | ${'fvj1:{"e\u{301}":2,"\u{e9}":1,"\u{ffff}":4,"\u{1f600}":3}'}
    ${'#Future@2 { x: #0x [01] }'}                      | ${'fvj1:{"/Future@2":{"x":{"/Bytes@1":"AQ"}}}'}
    ${'#Abc123@1234(null)'}                                | ${'fvj1:{"/Abc123@1234":null}'}
  `('writes $literal as $text', ({ literal, text }) => {
    expect(Fvj1Stringifier.stringify(program(literal))).toBe(text);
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
      'delimiter:{', 'type:"/BigInt@1"', 'punctuation::', 'blob:"AQ"', 'delimiter:}',
      'punctuation:,', 'float:2.5', 'punctuation:,', 'string:"s"', 'punctuation:,',
      'boolean:true', 'punctuation:,', 'null:null', 'punctuation:,',
      'delimiter:{', 'type:"/Undefined@1"', 'punctuation::', 'null:null', 'delimiter:}',
      'punctuation:,',
      'delimiter:{', 'type:"/Symbol@1"', 'punctuation::', 'symbol:"sym"', 'delimiter:}',
      'punctuation:,',
      'delimiter:{', 'type:"/SpecialNumber@1"', 'punctuation::', 'float:"NaN"', 'delimiter:}',
      'delimiter:]'
    ]);
    expect(kindsOf('{ a: #base64 [fid1: AQID], "/q": [hole, hole] }')).toStrictEqual([
      'prefix:fvj1:',
      'delimiter:{', 'type:"/object"', 'punctuation::',
      'delimiter:{', 'key:"/q"', 'punctuation::',
      'delimiter:[', 'delimiter:{', 'type:"/hole"', 'punctuation::', 'int:2', 'delimiter:}', 'delimiter:]',
      'punctuation:,', 'key:"a"', 'punctuation::',
      'delimiter:{', 'type:"/Hash@1"', 'punctuation::',
      'delimiter:{', 'key:"hash"', 'punctuation::', 'blob:"AQID"', 'punctuation:,',
      'key:"tag"', 'punctuation::', 'type:"fid1"', 'delimiter:}', 'delimiter:}',
      'delimiter:}', 'delimiter:}'
    ]);
    expect(kindsOf('{ "/q": 1.0 }')).toStrictEqual([
      'prefix:fvj1:',
      'delimiter:{', 'type:"/quote"', 'punctuation::',
      'delimiter:{', 'key:"/q"', 'punctuation::', 'float:1', 'delimiter:}',
      'delimiter:}'
    ]);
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
  const pickle   = (v) => new FabricPickle(TAG, v);
  const hash     = new FabricHash(
    new FabricSymbol('fid1'), new FabricBlob(new Uint8Array([1])));

  // Each row's `make` is `levels` levels. Records with a `/` key and no
  // tagged value inside are written under `/quote`; with a tagged value
  // inside, under `/object`.
  test.each`
    label                                  | make                          | inner      | levels
    ${'arrays'}                            | ${array}                      | ${ONE}     | ${1}
    ${'records'}                           | ${record}                     | ${ONE}     | ${1}
    ${'records written under `/quote`'}    | ${escaped}                    | ${ONE}     | ${1}
    ${'records written under `/object`'}   | ${escaped}                    | ${hash}    | ${1}
    ${'pickles, scalar state'}             | ${pickle}                     | ${ONE}     | ${1}
    ${'pickles, array state'}              | ${(v) => pickle(array(v))}    | ${ONE}     | ${2}
    ${'mixed, a hash at the bottom'}       | ${(v) => record(escaped(pickle(v)))}   | ${hash}    | ${3}
  `('$label: written at the limit, and a runtime error one level past it', ({ make, inner, levels }) => {
    const count   = Math.floor(MAX / levels);
    const atLimit = nest(make, inner, count);
    const past    = nest(array, atLimit, (MAX - (count * levels)) + 1);
    const text    = Fvj1Stringifier.stringify(atLimit);

    expect(Fvj1Parser.parseOne(text).equals(atLimit)).toBe(true);
    expect(Fvj1Stringifier.spans(atLimit).map((sp) => sp.text).join(''))
      .toBe(text);
    expect(() => Fvj1Stringifier.stringify(past)).toThrow(FlanRuntimeError);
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
    expect(() => Fvj1Stringifier.stringify(nest(pickle, ONE, 100_000)))
      .toThrow(TOO_DEEP);
  });
});

describe('Fvj1Stringifier.write()', () => {
  test('writes into a sink what `stringify()` and `spans()` make', () => {
    const texts = ['1', '[1, [2, hole * 3], { a: @b }]', '#Thing@1 { a: #0x[0102] }'];

    for (const text of texts) {
      const value  = Fval1Parser.parseOne(text);
      const whole  = new TextSink();
      const spans  = new SpanSink();
      const passed = [];
      const pass   =
        new TextPassSink((t) => passed.push(t), { batchLength: 5 });

      Fvj1Stringifier.write(value, whole);
      Fvj1Stringifier.write(value, spans);
      Fvj1Stringifier.write(value, pass);
      pass.end();

      expect(whole.text).toBe(Fvj1Stringifier.stringify(value));
      expect(spans.spans).toStrictEqual(Fvj1Stringifier.spans(value));
      expect(passed.join('')).toBe(whole.text);
    }
  });

  test('has written the text before the point of failure, through a sink that passes it on', () => {
    const passed = [];
    const pass   = new TextPassSink((t) => passed.push(t));

    expect(() => Fvj1Stringifier.write(program('[1, #"Odd Tag"(2)]'), pass))
      .toThrow(FlanRuntimeError);
    pass.flush();
    expect(passed.join('')).toBe('fvj1:[{"/BigInt@1":"AQ"},');
  });

  test.each`
    text                 | className
    ${'intrinsics.iota()'}          | ${'Iota'}
    ${'fn () => 1'}      | ${'Function'}
    ${'[1, intrinsics.iota()]'}     | ${'Iota'}
    ${'{ a: [fn () => 1] }'} | ${'Function'}
    ${'#T@1(intrinsics.iota())'}    | ${'Iota'}
  `('writing $text is a runtime error, for the class `$className`', ({ text, className }) => {
    const value =
      prepare(text).evaluate(envOf(new Vat(ImportSources.CORE)));

    expect(() => Fvj1Stringifier.stringify(value))
      .toThrow(FlanRuntimeError);
    expect(() => Fvj1Stringifier.stringify(value))
      .toThrow(`Cannot write a value of class \`${className}\` as FVJ1.`);
  });
});
