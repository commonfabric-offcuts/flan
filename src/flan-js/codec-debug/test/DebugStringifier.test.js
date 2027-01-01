import { DebugStringifier } from '@this/codec-debug';
import {
  CutLimits, Fval1Parser, Fval1Stringifier
} from '@this/codec-fval1';
import {
  FabricArray, FabricBlob, FabricFunction, FabricHash, FabricInt, FabricIota,
  FabricPickle, FabricRecord, FabricString, FabricSymbol
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { ImportSources, StandardImports, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { Span, SpanSink, TextPassSink, TextSink } from '@this/output';
import { Base64Url, StringUtil } from '@this/util';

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

/** A print sink which prints nothing. */
const QUIET_SINK = Object.freeze({
  printStr:   () => null,
  printValue: () => null
});

/**
 * Makes a vat with both of its streams.
 *
 * @returns {Vat} The vat.
 */
const newVat = () => new Vat(
  StandardImports.of({ stdout: QUIET_SINK, stderr: QUIET_SINK }));

const compact = (value) =>
  DebugStringifier.stringify(value, DebugStringifier.COMPACT);

// A value as Flan reads it: the odd tags are a syntax error in FVAL1.
const program = (text) =>
  prepare(text).evaluate(coreVat.globalEnvironment);
const parsed  = (text) => compact(program(text));

describe('DebugStringifier', () => {
  test('has the compact and indented forms, and no prefixed ones', () => {
    expect(DebugStringifier.FORMATS)
      .toStrictEqual(['compact', 'indented']);
    expect(DebugStringifier.COMPACT).toBe(Fval1Stringifier.COMPACT);
    expect(DebugStringifier.INDENTED)
      .toBe(Fval1Stringifier.INDENTED);

    const one = new FabricInt(1n);

    for (const format of ['compact:prefixed', 'indented:prefixed', 'x']) {
      expect(() => DebugStringifier.stringify(one, format))
        .toThrow(FlanArgError);
      expect(() => DebugStringifier.spans(one, format))
        .toThrow(FlanArgError);
    }
  });

  test('is FVAL1 wherever FVAL1 can write the value', () => {
    const value = Fval1Parser.parseOne(
      '{ a: [1, "x", #T@1(@s), hole * 2], b: #base64 [fid1: AQ],'
      + ' c: #EpochDay@1(7), d: #0x [0102], e: #widget@1(1.0) }');

    for (const format of DebugStringifier.FORMATS) {
      expect(DebugStringifier.stringify(value, format))
        .toBe(Fval1Stringifier.stringify(value, format));
    }

    expect(DebugStringifier.stringify(value))
      .toBe(Fval1Stringifier.stringify(value));
  });

  test('writes a tag that fits the unquoted syntax Flan reads in its place as it is, and quotes the rest', () => {
    expect(parsed('#com.example.Draft {}')).toBe('#com.example.Draft{}');
    expect(parsed('#"a.b"(1)')).toBe('#a.b(1)');
    expect(parsed('#"widget"(1)')).toBe('#"widget"(1)');
    expect(parsed('#"widget@1"(1)')).toBe('#widget@1(1)');
    expect(parsed('#"Abc@0"(1)')).toBe('#"Abc@0"(1)');
    expect(parsed('#"a..b"(1)')).toBe('#"a..b"(1)');
    expect(parsed('#"a."(1)')).toBe('#"a."(1)');
    expect(parsed('#"a.1"(1)')).toBe('#"a.1"(1)');
    expect(parsed('#"a@1.b"(1)')).toBe('#"a@1.b"(1)');
    expect(parsed('#"Odd Tag"(1)')).toBe('#"Odd Tag"(1)');
    expect(parsed('#""(1)')).toBe('#""(1)');
    expect(parsed('#"/x"(1)')).toBe('#"/x"(1)');
    expect(parsed('#base64 ["x-y": AQ]')).toBe('#base64["x-y":AQ]');
    expect(parsed('#base64 ["a.b": AQ]')).toBe('#base64[a.b:AQ]');
    expect(parsed('#base64 ["widget": AQ]')).toBe('#base64[widget:AQ]');
    expect(parsed('#base64 ["a b\\n": AQ]')).toBe('#base64["a b\\n":AQ]');
  });

  test('writes a tag with `_` in it as any other, in or out of its FVAL1 syntax', () => {
    expect(parsed('#a_b@1(1)')).toBe('#a_b@1(1)');
    expect(parsed('#_@1(1)')).toBe('#_@1(1)');
    expect(parsed('#_x.y_ [1]')).toBe('#_x.y_[1]');
    expect(parsed('#"_x"(1)')).toBe('#"_x"(1)');
    expect(parsed('#"1_"(1)')).toBe('#"1_"(1)');
    expect(parsed('#base64 [my_hash: AQ]')).toBe('#base64[my_hash:AQ]');
    expect(parsed('#base64 ["_x.y_": AQ]')).toBe('#base64[_x.y_:AQ]');
    expect(parsed('#quant (_: 1)')).toBe('#quant(_:1)');
    expect(parsed('{ a_b: @_x, "_": @"1_" }')).toBe('{_:@"1_",a_b:@_x}');
  });

  test('writes record keys as FVAL1 does: a tag or a whole number unquoted', () => {
    const value = Fval1Parser.parseOne(
      '{ Tag@1: 1, "a.b": 2, a.b@1: 3, 10: 4, "01": 5, "x y": 6 }');

    expect(compact(value))
      .toBe('{"01":5,10:4,Tag@1:1,"a.b":2,a.b@1:3,"x y":6}');
    expect(DebugStringifier.stringify(value))
      .toBe(Fval1Stringifier.stringify(value));
    expect(parsed('#com.example.Draft { p.q@1: 1, "p.q": 2 }'))
      .toBe('#com.example.Draft{"p.q":2,p.q@1:1}');
  });

  test('writes a pickle tag of any length or content', () => {
    const tag   = 'x'.repeat(300);
    const value =
      new FabricPickle(new FabricSymbol(tag), new FabricInt(1n));
    const hash  = new FabricHash(
      new FabricSymbol('a\u{1f600}'), new FabricBlob(new Uint8Array([1])));

    expect(compact(value)).toBe(`#"${tag}"(1)`);
    expect(compact(hash)).toBe(`#base64["a\u{1f600}":${Base64Url.encode(new Uint8Array([1]))}]`);
  });

  test('quotes a tag past a size limit, and only then', () => {
    const write = (tag) => compact(
      new FabricPickle(new FabricSymbol(tag), new FabricInt(1n)));
    const writeHash = (tag) => compact(
      new FabricHash(new FabricSymbol(tag), new FabricBlob(new Uint8Array())));
    const parts = (n) => Array.from({ length: n }, () => 'a').join('.');

    expect(write(`${'x'.repeat(100)}@1`)).toBe(`#${'x'.repeat(100)}@1(1)`);
    expect(write(`${'x'.repeat(101)}@1`)).toBe(`#"${'x'.repeat(101)}@1"(1)`);
    expect(writeHash('x'.repeat(100))).toBe(`#base64[${'x'.repeat(100)}:]`);
    expect(writeHash('x'.repeat(101))).toBe(`#base64["${'x'.repeat(101)}":]`);
    expect(write(parts(10))).toBe(`#${parts(10)}(1)`);
    expect(write(parts(11))).toBe(`#"${parts(11)}"(1)`);
    expect(write('a@1234567890')).toBe('#a@1234567890(1)');
    expect(write('a@12345678901')).toBe('#"a@12345678901"(1)');
  });

  test('writes a pickle with a prefixed, unversioned tag as the pickle it is', () => {
    const value  = new FabricPickle(new FabricSymbol('com.example.Draft'),
      new FabricRecord([['name', new FabricSymbol('florp')]]));
    const inside = new FabricRecord([['g', new FabricArray([value])]]);

    expect(compact(value)).toBe('#com.example.Draft{name:@florp}');
    expect(compact(inside)).toBe('{g:[#com.example.Draft{name:@florp}]}');
    expect(DebugStringifier.stringify(value)).toBe(
      '#com.example.Draft {\n  name: @florp\n}');
  });

  test('has spans whose text is what stringify() writes', () => {
    const value =
      program('[#"Odd Tag"(#base64 ["x-y": AQ]), #com.example.Draft(1)]');

    for (const format of DebugStringifier.FORMATS) {
      const spans = DebugStringifier.spans(value, format);

      expect(Object.isFrozen(spans)).toBe(true);
      expect(spans.every((s) => s instanceof Span)).toBe(true);
      expect(Span.textOf(spans))
        .toBe(DebugStringifier.stringify(value, format));
    }
  });

  test('throws an argument error for a non-value', () => {
    // @ts-expect-error: a bigint for a value, on purpose
    expect(() => DebugStringifier.stringify(1n)).toThrow(FlanArgError);
    // @ts-expect-error: a string for a value, on purpose
    expect(() => DebugStringifier.spans('x')).toThrow(FlanArgError);
  });
});

describe('DebugStringifier nesting depth', () => {
  /**
   * Makes arrays nested to a depth, around an integer.
   *
   * @param {number} count How many levels.
   * @returns {*} The value.
   */
  const arrays = (count) => {
    let value = /** @type {*} */ (FabricInt.from(1));

    for (let i = 0; i < count; i++) {
      value = new FabricArray([value]);
    }

    return value;
  };

  // Past the formats' limit, and well within the engine's stack wherever
  // the tests run.
  test.each([513, 1000])('writes a value %i levels deep with no limit, in every form and as spans', (count) => {
    const value = arrays(count);
    const text  = (format) =>
      DebugStringifier.stringify(value, format, 2, false, CutLimits.NONE);

    expect(text('compact')).toBe(`${'['.repeat(count)}1${']'.repeat(count)}`);
    expect(text('indented').split('\n').length).toBe((2 * count) + 1);
    expect(Span.textOf(DebugStringifier.spans(
      value, DebugStringifier.COMPACT, 2, false, CutLimits.NONE)))
      .toBe(text('compact'));
  });

  test('cuts a value deeper than 50 levels, when given no limits', () => {
    const cut = `${'['.repeat(51)}...size 1${']'.repeat(51)}`;

    expect(compact(arrays(50))).toBe(`${'['.repeat(50)}1${']'.repeat(50)}`);
    expect(compact(arrays(51))).toBe(cut);
    expect(compact(arrays(100000))).toBe(cut);
  });
});

describe('DebugStringifier limits', () => {
  test('are 100 items and a length of 1000, when none are given', () => {
    const ones = (n) => new FabricArray(new Array(n).fill(FabricInt.from(1)));
    const text = (n) => new FabricString('x'.repeat(n));

    expect(compact(ones(100))).toBe(`[${'1,'.repeat(99)}1]`);
    expect(compact(ones(105))).toBe(`[${'1,'.repeat(100)}...size 105]`);
    expect(compact(text(1000))).toBe(`"${'x'.repeat(1000)}"`);
    expect(compact(text(1005))).toBe(`"${'x'.repeat(1000)}"(...size 1005)`);
  });

  test('are the ones given, in every entry point', () => {
    const value  = Fval1Parser.parseOne('[1, 2, 3]');
    const limits = new CutLimits(1, 2, 3);
    const sink   = new TextSink();

    DebugStringifier.write(value, 'compact', sink, 2, false, limits);
    expect(sink.text).toBe('[1,2,...size 3]');
    expect(DebugStringifier.stringify(value, 'compact', 2, false, limits))
      .toBe('[1,2,...size 3]');
    expect(Span.textOf(
      DebugStringifier.spans(value, 'compact', 2, false, limits)))
      .toBe('[1,2,...size 3]');
    expect(() => DebugStringifier.stringify(value, 'compact', 2, false,
      // @ts-expect-error: a number for the limits, on purpose
      5)).toThrow(FlanArgError);
  });

  test('leave a label only where what it is of is written', () => {
    const value  = prepare('[[[stdout]], [stdout], stdout, [stdout]]')
      .evaluate(envOf(newVat()));
    const text   = (depth, items, length) => DebugStringifier.stringify(
      value, 'compact', 2, false, new CutLimits(depth, items, length));

    expect(text(3, 9, 9)).toBe('[[[#1=#OutputStream(stdout)]],[#1],#1,[#1]]');
    expect(text(2, 9, 9)).toBe('[[[...size 1]],[#1=#OutputStream(stdout)],#1,[#1]]');
    expect(text(1, 9, 9)).toBe('[[...size 1],[...size 1],#OutputStream(stdout),[...size 1]]');
    expect(text(2, 2, 9)).toBe('[[[...size 1]],[#OutputStream(stdout)],...size 4]');
  });

  test('stop a value whose shared parts would make its text too long', () => {
    let value = prepare('stdout').evaluate(envOf(newVat()));

    for (let i = 0; i < 60; i++) {
      value = new FabricArray([value, value]);
    }

    const text = DebugStringifier.stringify(
      value, 'compact', 2, false, new CutLimits(10, 100, 1000));

    expect(text.split('...size 2').length).toBe(1025);
  });

  describe('on the whole text', () => {
    const value = Fval1Parser.parseOne(
      '{ a: [1, 23], b: "x\\ny", c: #0x[00] }');
    const cutAt = (limit, format) => DebugStringifier.stringify(value, format,
      2, false, new CutLimits(Infinity, Infinity, Infinity, limit));

    test('leave a text of just that length whole', () => {
      for (const format of DebugStringifier.FORMATS) {
        const whole = cutAt(Infinity, format);

        expect(cutAt(whole.length, format)).toBe(whole);
        expect(cutAt(whole.length - 1, format)).not.toBe(whole);
        expect(cutAt(whole.length - 1, format))
          .toMatch(/cut at [0-9]+ characters$/);
      }
    });

    test('cut a longer one after a whole span, and write the notice', () => {
      expect(cutAt(5, 'compact')).toBe('{a:[1...cut at 5 characters');
      expect(cutAt(6, 'compact')).toBe('{a:[1,...cut at 6 characters');
      expect(cutAt(7, 'compact')).toBe('{a:[1,...cut at 7 characters');
      expect(cutAt(8, 'compact')).toBe('{a:[1,23...cut at 8 characters');
      expect(cutAt(20, 'indented'))
        .toBe('{\n  a: [\n    1,\n... cut at 20 characters');
      expect(cutAt(45, 'indented')).toBe(
        '{\n  a: [\n    1,\n    23\n  ],\n  b: """\n    x\n... cut at 45 characters');
    });

    test('leave nothing but the notice where the first span is too long', () => {
      const text = new FabricString('abcdef');

      for (const [format, mark] of [
        ['compact', '...cut at 3 characters'], ['indented', '... cut at 3 characters']
      ]) {
        expect(DebugStringifier.stringify(text, format, 2, false,
          new CutLimits(1, 1, 1000, 3))).toBe(mark);
      }
    });

    test('is 100000 code points in the compact form, when none is given', () => {
      const row = new FabricArray(new Array(100).fill(new FabricInt(123456n)));
      const all = compact(new FabricArray(new Array(100).fill(
        new FabricArray(new Array(100).fill(row)))));

      expect(all.endsWith('...cut at 100000 characters')).toBe(true);
      expect(all.length).toBeGreaterThan(99990);
      expect(all.length).toBeLessThan(100030);
    });

    test('is 1000 lines in the indented form, when none is given', () => {
      const all  = DebugStringifier.stringify(
        new FabricArray(new Array(100).fill(
          new FabricArray(new Array(100).fill(new FabricInt(1n))))));
      const text = all.split('\n');

      expect(text.length).toBe(1001);
      expect(text[1000]).toBe('... cut at 1000 lines');
      expect(text[999]).toBe('    1,');
    });

    test('is on lines too, and the notice gives the limit which was reached', () => {
      const cut = (maxText, maxLines) => DebugStringifier.stringify(value,
        'indented', 2, false,
        new CutLimits(Infinity, Infinity, Infinity, maxText, maxLines));

      expect(cut(Infinity, 1)).toBe('{\n... cut at 1 line');
      expect(cut(Infinity, 3)).toBe('{\n  a: [\n    1,\n... cut at 3 lines');
      expect(cut(1000, 3)).toBe(cut(Infinity, 3));
      expect(cut(12, 3)).toBe('{\n  a: [\n... cut at 12 characters');
      expect(cut(1, 5)).toBe('{\n... cut at 1 character');
      // A multi-line string's lines count.
      expect(cut(Infinity, 7))
        .toBe('{\n  a: [\n    1,\n    23\n  ],\n  b: """\n    x\n... cut at 7 lines');
      expect(cut(Infinity, 11)).toBe(cut(Infinity, Infinity));
    });

    test('pass on another\'s error, or a sink\'s', () => {
      const sink = new TextPassSink(() => {
        throw new FlanRuntimeError('Florp.');
      }, { batchLength: 4 });

      expect(() => DebugStringifier.write(value, 'compact', sink))
        .toThrow('Florp.');
    });
  });
});

describe('DebugStringifier.write()', () => {
  test.each(DebugStringifier.FORMATS)('writes into a sink what `stringify()` and `spans()` make, in format %s', (format) => {
    for (const text of ['1', '[1, #"Odd Tag"(2), { a: @b }]']) {
      const value  = program(text);
      const whole  = new TextSink();
      const spans  = new SpanSink();
      const passed = [];
      const pass   =
        new TextPassSink((t) => passed.push(t), { batchLength: 5 });

      DebugStringifier.write(value, format, whole);
      DebugStringifier.write(value, format, spans);
      DebugStringifier.write(value, format, pass);
      pass.end();

      expect(whole.text).toBe(DebugStringifier.stringify(value, format));
      expect(spans.spans).toStrictEqual(DebugStringifier.spans(value, format));
      expect(passed.join('')).toBe(whole.text);
    }
  });

  test('labels an `iota` or object which comes up more than once, in every form', () => {
    const value = prepare('[stdout, stdout.iota, stdout, #T@1(stderr)]')
      .evaluate(envOf(newVat()));
    const text  =
      '[#1=#OutputStream(stdout),#Iota(stdout),#1,#T@1(#OutputStream(stderr))]';

    // Whether it is to show state or not: no object here has any.
    for (const state of [false, true]) {
      const spans =
        DebugStringifier.spans(value, DebugStringifier.COMPACT, 2, state);
      const sink  = new TextSink();

      DebugStringifier.write(value, DebugStringifier.COMPACT, sink, 2, state);

      expect(sink.text).toBe(text);
      expect(Span.textOf(spans)).toBe(text);
      expect(spans.filter((sp) => sp.kind.name === 'keyword')
        .map((sp) => sp.text)).toStrictEqual(['#1=', '#1']);
      expect(
        DebugStringifier.stringify(value, DebugStringifier.INDENTED, 2, state))
        .toBe('[\n  #1=#OutputStream(stdout),\n  #Iota(stdout),\n  #1,\n'
          + '  #T@1(#OutputStream(stderr))\n]');
    }
  });

  test('numbers the labels of each value from 1', () => {
    const value = prepare('[stdout, stdout]').evaluate(envOf(newVat()));

    expect(compact(value)).toBe('[#1=#OutputStream(stdout),#1]');
    expect(compact(value)).toBe('[#1=#OutputStream(stdout),#1]');
  });

  test('throws for a value whose shared parts make its text too long', () => {
    let value = prepare('stdout').evaluate(envOf(newVat()));

    // The text would be of over 2^60 characters, so this would never end if
    // finding what to label took as long as writing it.
    for (let i = 0; i < 60; i++) {
      value = new FabricArray([value, value]);
    }

    StringUtil._testing_withMaxLength(10000, () => {
      for (const limits of [new CutLimits(50, 100, 1000), CutLimits.NONE]) {
        expect(() =>
          DebugStringifier.stringify(value, 'compact', 2, false, limits))
          .toThrow(FlanRuntimeError);
      }
    });

    // With a limit on the whole text, it is cut there instead.
    expect(compact(value).length).toBeLessThan(100100);
  });

  test('checks its format', () => {
    const value = program('1');

    expect(() => DebugStringifier.write(value, 'florp', new TextSink()))
      .toThrow(FlanArgError);
  });

  test('writes an `iota` or an object by its class and its `iota`\'s name or sequence number', () => {
    // Each in a vat of its own, so that every count starts right after the
    // vat's built-in objects.
    const first  = newVat().makeIota().sequence;
    const result = (text) =>
      prepare(text).evaluate(envOf(newVat()));

    for (const format of DebugStringifier.FORMATS) {
      expect(DebugStringifier.stringify(result('intrinsics.iota()'), format))
        .toBe(`#Iota(${first})`);
      expect(DebugStringifier.stringify(result('fn f() => 1'), format))
        .toBe('#Function(f)');
      expect(DebugStringifier.stringify(result('(fn f() => 1).iota'), format))
        .toBe('#Iota(f)');
    }

    expect(compact(result('[fn f() => 1, { a: intrinsics.iota() }, #T@1(intrinsics.iota())]')))
      .toBe(`[#Function(f),{a:#Iota(${first + 1n})},#T@1(#Iota(${first + 2n}))]`);
    expect(compact(new FabricFunction(
      new FabricIota(5n, 'odd name'), 0, () => new FabricInt(0n))))
      .toBe('#Function("odd name")');
    expect(compact(new FabricIota(5n, 'odd name'))).toBe('#Iota("odd name")');
    expect(compact(new FabricFunction(
      new FabricIota(5n), 0, () => new FabricInt(0n))))
      .toBe('#Function(5)');
    expect(compact(result('[stdout.iota, stderr]')))
      .toBe('[#Iota(stdout),#OutputStream(stderr)]');
    expect(DebugStringifier.spans(result('intrinsics.iota()'), 'compact')
      .map((span) => [span.kind.name, span.text])).toStrictEqual([
      ['type', '#Iota'], ['delimiter', '('], ['int', `${first}`],
      ['delimiter', ')']
    ]);
  });

  test('writes a class as `#Class(...)`, whatever its metaclass', () => {
    const result = (text) =>
      prepare(text).evaluate(envOf(newVat()));

    expect(compact(result('[(1).class, stdout.class, stdout.class.class, (1).class.class.class]')))
      .toBe('[#Class(Int),#Class(OutputStream),#Class("metaclass OutputStream"),#Class(Class)]');
  });

  describe('indent', () => {
    const value = Fval1Parser.parseOne('[[1], @a]');

    test('indents by the number given, 2 by default', () => {
      expect(DebugStringifier.DEFAULT_INDENT).toBe(2);
      expect(DebugStringifier.stringify(value, 'indented', 4))
        .toBe('[\n    [\n        1\n    ],\n    @a\n]');
      expect(DebugStringifier.stringify(value))
        .toBe(DebugStringifier.stringify(value, 'indented', 2));

      const out = new TextSink();

      DebugStringifier.write(value, 'indented', out, 1);
      expect(out.text).toBe('[\n [\n  1\n ],\n @a\n]');
    });
  });
});
