import { Fval1Parser } from '@this/codec-fval1';
import { JsonParser, JsonStringifier } from '@this/codec-json';
import {
  FabricArray, FabricFloat, FabricPickle, FabricRecord, FabricString,
  FabricSymbol
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { Span, SpanKind, SpanSink, TextPassSink, TextSink } from '@this/output';
import { FormatLimits } from '@this/util';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/** @typedef {import('@this/flan-exec').Vat['globalEnvironment']} Environment */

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

const write = (literal) =>
  JsonStringifier.stringify(Fval1Parser.parseOne(literal));

describe('JsonStringifier.stringify()', () => {
  test.each`
    literal                             | text
    ${'null'}                           | ${'null'}
    ${'true'}                           | ${'true'}
    ${'false'}                          | ${'false'}
    ${'42.0'}                            | ${'42'}
    ${'1.0'}                             | ${'1'}
    ${'-0.0'}                            | ${'-0'}
    ${'0.1'}                            | ${'0.1'}
    ${'1e21'}                           | ${'1e+21'}
    ${'1.5e-7'}                         | ${'1.5e-7'}
    ${'5e-324'}                         | ${'5e-324'}
    ${'""'}                             | ${'""'}
    ${'"s"'}                            | ${'"s"'}
    ${'"a\\"b\\\\c/"'}                  | ${'"a\\"b\\\\c/"'}
    ${'"\\u{8, c}\\n\\r\\t"'}           | ${'"\\b\\f\\n\\r\\t"'}
    ${'"\\u{1, 1f, 7f}"'}               | ${'"\\u0001\\u001f\x7f"'}
    ${'"\\u{d800}"'}                    | ${'"\\ud800"'}
    ${'"\\u{dc00, d800}x\\u{80, 9f}"'}        | ${'"\\udc00\\ud800x\u{80}\u{9f}"'}
    ${'"\\u{2028}é😀"'}                 | ${'"\u2028é😀"'}
    ${'[]'}                             | ${'[]'}
    ${'{}'}                             | ${'{}'}
    ${'[1.0]'}                           | ${'[\n  1\n]'}
    ${'[1.0, [2.0, []], {}]'}             | ${'[\n  1,\n  [\n    2,\n    []\n  ],\n  {}\n]'}
    ${'{ a: 1.0 }'}                      | ${'{\n  "a": 1\n}'}
    ${'{ b: 1.0, a: { c: [true] } }'}    | ${'{\n  "a": {\n    "c": [\n      true\n    ]\n  },\n  "b": 1\n}'}
    ${'{ "a b": 1.0, "": 2.0, "/x": 3.0 }'} | ${'{\n  "": 2,\n  "/x": 3,\n  "a b": 1\n}'}
  `('writes $literal as $text', ({ literal, text }) => {
    expect(write(literal)).toBe(text);
  });

  test('throws a runtime error for a prefixed, unversioned tag, as the pickle it is, alone or inside a value', () => {
    const globals = new FabricPickle(new FabricSymbol('com.example.Draft'),
      new FabricRecord([['name', new FabricSymbol('florp')]]));

    for (const value of [globals, new FabricArray([globals])]) {
      for (const form of JsonStringifier.FORMS) {
        expect(() => JsonStringifier.stringify(value, form))
          .toThrow(FlanRuntimeError);
        expect(() => JsonStringifier.stringify(value, form))
          .toThrow('Cannot write a value of class `Pickle` as JSON.');
      }
    }
  });

  test.each`
    literal                      | message
    ${'1'}                       | ${'Cannot write a value of class `Int` as JSON.'}
    ${'-1'}                      | ${'Cannot write a value of class `Int` as JSON.'}
    ${'undefined'}               | ${'Cannot write a value of class `Undefined` as JSON.'}
    ${'@sym'}                    | ${'Cannot write a value of class `Symbol` as JSON.'}
    ${'#0x [01]'}                | ${'Cannot write a value of class `Blob` as JSON.'}
    ${'#base64 [fid1: AQID]'}    | ${'Cannot write a value of class `Hash` as JSON.'}
    ${'#T@1(null)'}              | ${'Cannot write a value of class `Pickle` as JSON.'}
    ${'#EpochDay@1(7)'}          | ${'Cannot write a value of class `Pickle` as JSON.'}
    ${'nan'}                     | ${'Cannot write the float `nan` as JSON.'}
    ${'infinity'}                | ${'Cannot write the float `infinity` as JSON.'}
    ${'-infinity'}               | ${'Cannot write the float `-infinity` as JSON.'}
    ${'[hole, 1.0]'}              | ${'Cannot write an array with holes as JSON.'}
    ${'[1.0, hole * 2]'}          | ${'Cannot write an array with holes as JSON.'}
    ${'{ a: [null, { b: 1 }] }'} | ${'Cannot write a value of class `Int` as JSON.'}
    ${'{ a: [nan] }'}            | ${'Cannot write the float `nan` as JSON.'}
  `('throws a runtime error for $literal', ({ literal, message }) => {
    expect(() => write(literal)).toThrow(FlanRuntimeError);
    expect(() => write(literal)).toThrow(message);
  });

  test('requires a value', () => {
    // @ts-expect-error: a number for a value, on purpose
    expect(() => JsonStringifier.stringify(1)).toThrow(FlanArgError);
    // @ts-expect-error: `null` for a value, on purpose
    expect(() => JsonStringifier.spans(null)).toThrow(FlanArgError);
  });
});

describe('JsonStringifier.spans()', () => {
  const kindsOf = (text) => JsonStringifier
    .spans(Fval1Parser.parseOne(text))
    .map((s) => `${s.kind.name}:${s.text}`);

  test('is what stringify() joins, frozen, with newlines as their own spans', () => {
    const value = Fval1Parser.parseOne('[1.0, "a\\nb", { "x": [] }]');
    const spans = JsonStringifier.spans(value);

    expect(Object.isFrozen(spans)).toBe(true);
    expect(spans.every((s) => s instanceof Span)).toBe(true);
    expect(Span.textOf(spans)).toBe(JsonStringifier.stringify(value));
    expect(spans.every((s) => !s.text.includes('\n') || (s.text === '\n')))
      .toBe(true);
    expect(spans.filter((s) => s.text === '\n')
      .every((s) => s.kind === SpanKind.WHITESPACE)).toBe(true);
  });

  test('gives each piece its kind', () => {
    expect(kindsOf('[1.0, 2.5, "s", true, null]')).toStrictEqual([
      'delimiter:[',
      'whitespace:\n', 'indent:  ', 'float:1', 'punctuation:,',
      'whitespace:\n', 'indent:  ', 'float:2.5', 'punctuation:,',
      'whitespace:\n', 'indent:  ', 'string:"s"', 'punctuation:,',
      'whitespace:\n', 'indent:  ', 'boolean:true', 'punctuation:,',
      'whitespace:\n', 'indent:  ', 'null:null',
      'whitespace:\n', 'delimiter:]'
    ]);
    expect(kindsOf('{ a: { b: [] } }')).toStrictEqual([
      'delimiter:{',
      'whitespace:\n', 'indent:  ', 'key:"a"', 'punctuation::', 'whitespace: ',
      'delimiter:{',
      'whitespace:\n', 'indent:    ', 'key:"b"', 'punctuation::', 'whitespace: ',
      'delimiter:[', 'delimiter:]',
      'whitespace:\n', 'indent:  ', 'delimiter:}',
      'whitespace:\n', 'delimiter:}'
    ]);
  });
});

describe('compact form', () => {
  const compact = (literal) =>
    JsonStringifier.stringify(Fval1Parser.parseOne(literal), 'compact');

  test.each`
    literal                                      | text
    ${'null'}                                    | ${'null'}
    ${'true'}                                    | ${'true'}
    ${'1.5'}                                     | ${'1.5'}
    ${'"a b"'}                                   | ${'"a b"'}
    ${'[]'}                                      | ${'[]'}
    ${'{}'}                                      | ${'{}'}
    ${'[1.0, [2.0, []], "x"]'}                     | ${'[1,[2,[]],"x"]'}
    ${'{ a: 1.0, b: { c: [true, null] }, d: {} }'} | ${'{"a":1,"b":{"c":[true,null]},"d":{}}'}
  `('writes $literal as $text', ({ literal, text }) => {
    expect(compact(literal)).toBe(text);
  });

  test('has no whitespace spans, and the same kinds as the indented form', () => {
    const value = Fval1Parser.parseOne('{ a: [1.0, "s", true, null], b: {} }');
    const spans = JsonStringifier.spans(value, JsonStringifier.COMPACT);
    const kinds = (list) => list
      .map((s) => s.kind)
      .filter((k) => (k !== SpanKind.WHITESPACE) && (k !== SpanKind.INDENT));

    expect(Object.isFrozen(spans)).toBe(true);
    expect(spans.some((s) => s.kind === SpanKind.WHITESPACE)).toBe(false);
    expect(spans.some((s) => s.kind === SpanKind.INDENT)).toBe(false);
    expect(kinds(spans)).toStrictEqual(kinds(JsonStringifier.spans(value)));
  });

  test('throws for what the indented form throws for', () => {
    expect(() => compact('1')).toThrow(FlanRuntimeError);
    expect(() => compact('[1.0, hole, 2.0]')).toThrow(FlanRuntimeError);
    expect(() => compact('{ a: nan }')).toThrow(FlanRuntimeError);
    expect(() => compact('{ a: [@x] }')).toThrow(FlanRuntimeError);
  });

  test('reads back as the same value', () => {
    const value = Fval1Parser.parseOne('{ a: [1.0, "s\\n", true, null], b: {} }');

    expect(JsonParser.parseOne(compact('{ a: [1.0, "s\\n", true, null], b: {} }'))
      .equals(value)).toBe(true);
  });

  test('throws an argument error for an unknown form', () => {
    expect(() => JsonStringifier.spans(Fval1Parser.parseOne('1.0'), 'tight'))
      .toThrow(FlanArgError);
    expect(JsonStringifier.FORMS).toStrictEqual(['indented', 'compact']);
  });
});

describe('the JSONC prefix', () => {
  test('is one `prefix` span of the comment', () => {
    const spans = JsonStringifier.jsoncPrefixSpans();

    expect(Object.isFrozen(spans)).toBe(true);
    expect(spans.map((s) => [s.kind, s.text])).toStrictEqual(
      [[SpanKind.PREFIX, '// -*- jsonc -*-']]);
    expect(JsonStringifier.JSONC_PREFIX).toBe('// -*- jsonc -*-');
  });
});

describe('round trips', () => {
  test('every JSON-representable value survives writing and reading back', () => {
    const literal = '{ a: [1.0, -0.0, 2.5e-10, 1e+300, "x\\n\\u{d800}é😀", true, false, null, [], {}], "b c": { d: [[[]]] } }';
    const value   = Fval1Parser.parseOne(literal);
    const back    = JsonParser.parseOne(JsonStringifier.stringify(value));

    expect(back.equals(value)).toBe(true);
    expect(Object.is(back.getElseNull('a').getElseNull(1).value, -0)).toBe(true);
  });

  test('negative zero survives', () => {
    const text = JsonStringifier.stringify(new FabricFloat(-0));
    const back = JsonParser.parseOne(text);
    expect(Object.is(back.value, -0)).toBe(true);
  });

  test('a JSON number comes back as the same float, not an `int`', () => {
    const text = JsonStringifier.stringify(new FabricFloat(7));
    const back = JsonParser.parseOne(text);
    expect(back).toBeInstanceOf(FabricFloat);
    expect(JsonStringifier.stringify(back)).toBe('7');
  });
});

describe('arrays with holes', () => {
  test('are a runtime error however the hole got there', () => {
    const builder = new FabricArray.Builder();
    builder.addElement(new FabricString('a'));
    builder.addHoles(1);
    expect(() => JsonStringifier.stringify(builder.build()))
      .toThrow('Cannot write an array with holes as JSON.');
  });
});

describe('nesting depth', () => {
  const MAX      = FormatLimits.MAX_DEPTH;
  const TOO_DEEP = `Cannot write the value: nesting too deep: more than ${MAX} levels.`;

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

  const ONE    = new FabricFloat(1);
  const array  = (v) => new FabricArray([v]);
  const record = (v) => new FabricRecord([['a', v]]);

  test.each`
    label        | make                         | levels
    ${'arrays'}  | ${array}                     | ${1}
    ${'objects'} | ${record}                    | ${1}
    ${'mixed'}   | ${(v) => array(record(v))}   | ${2}
  `('$label: written at the limit in both forms, and a runtime error one level past it', ({ make, levels }) => {
    const atLimit = nest(make, ONE, MAX / levels);
    const past    = array(atLimit);

    for (const form of JsonStringifier.FORMS) {
      const text = JsonStringifier.stringify(atLimit, form);

      expect(JsonParser.parseOne(text).equals(atLimit)).toBe(true);
      expect(JsonStringifier.spans(atLimit, form).map((sp) => sp.text).join(''))
        .toBe(text);
      expect(() => JsonStringifier.stringify(past, form))
        .toThrow(FlanRuntimeError);
      expect(() => JsonStringifier.stringify(past, form)).toThrow(TOO_DEEP);
      expect(() => JsonStringifier.spans(past, form)).toThrow(TOO_DEEP);
    }
  });

  test('closes levels as it goes: siblings each reach the limit', () => {
    const sibling = nest(array, ONE, MAX - 1);
    const value   = new FabricArray([sibling, sibling]);

    expect(JsonParser.parseOne(JsonStringifier.stringify(value))
      .equals(value)).toBe(true);
    expect(() => JsonStringifier.stringify(
      new FabricArray([sibling, array(sibling)]))).toThrow(TOO_DEEP);
  });

  test('throws a runtime error for a value far past the limit as quickly', () => {
    expect(() => JsonStringifier.stringify(nest(record, ONE, 100_000)))
      .toThrow(TOO_DEEP);
  });
});

describe('JsonStringifier.write()', () => {
  test.each(JsonStringifier.FORMS)('writes into a sink what `stringify()` and `spans()` make, in form %s', (form) => {
    for (const text of ['1.0', '"x\\ny"', '[1.0, [true, null], { a: "b", c: [] }]']) {
      const value  = Fval1Parser.parseOne(text);
      const whole  = new TextSink();
      const spans  = new SpanSink();
      const passed = [];
      const pass   =
        new TextPassSink((t) => passed.push(t), { batchLength: 5 });

      JsonStringifier.write(value, form, whole);
      JsonStringifier.write(value, form, spans);
      JsonStringifier.write(value, form, pass);
      pass.end();

      expect(whole.text).toBe(JsonStringifier.stringify(value, form));
      expect(spans.spans).toStrictEqual(JsonStringifier.spans(value, form));
      expect(passed.join('')).toBe(whole.text);
    }
  });

  test('checks its form', () => {
    const value = Fval1Parser.parseOne('1.0');

    expect(() => JsonStringifier.write(value, 'florp', new TextSink()))
      .toThrow(FlanArgError);
  });

  test('has written the text before the point of failure, through a sink that passes it on', () => {
    const passed = [];
    const pass   = new TextPassSink((t) => passed.push(t));

    expect(() => JsonStringifier.write(Fval1Parser.parseOne('[1.0, 2]'),
      'compact', pass)).toThrow(FlanRuntimeError);
    pass.flush();
    expect(passed.join('')).toBe('[1,');
  });

  test.each`
    text                 | className
    ${'intrinsics.iota()'}          | ${'Iota'}
    ${'fn () => 1'}      | ${'Function'}
    ${'[1.0, intrinsics.iota()]'}    | ${'Iota'}
    ${'{ a: [fn () => 1] }'} | ${'Function'}
  `('writing $text is a runtime error, for the class `$className`', ({ text, className }) => {
    const value =
      prepare(text).evaluate(envOf(new Vat(ImportSources.CORE)));

    expect(() => JsonStringifier.stringify(value))
      .toThrow(FlanRuntimeError);
    expect(() => JsonStringifier.stringify(value))
      .toThrow(`Cannot write a value of class \`${className}\` as JSON.`);
  });

  describe('indent', () => {
    const value = Fval1Parser.parseOne('{ a: [1.0, "x"] }');

    test.each`
      indent | text
      ${1}   | ${'{\n "a": [\n  1,\n  "x"\n ]\n}'}
      ${3}   | ${'{\n   "a": [\n      1,\n      "x"\n   ]\n}'}
    `('indents by $indent', ({ indent, text }) => {
      expect(JsonStringifier.stringify(value, 'indented', indent)).toBe(text);
      expect(JsonStringifier.spans(value, 'indented', indent)
        .map((s) => s.text).join('')).toBe(text);

      const out = new TextSink();

      JsonStringifier.write(value, 'indented', out, indent);
      expect(out.text).toBe(text);
    });

    test('defaults to 2', () => {
      expect(JsonStringifier.DEFAULT_INDENT).toBe(2);
      expect(JsonStringifier.stringify(value))
        .toBe(JsonStringifier.stringify(value, 'indented', 2));
    });

    test.each([0, 2.5])('throws for %p', (indent) => {
      expect(() => JsonStringifier.stringify(value, 'indented', indent))
        .toThrow(FlanArgError);
    });
  });
});
