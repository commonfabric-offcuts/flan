import { DebugStringifier } from '@this/codec-debug';
import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import {
  FabricArray, FabricBlob, FabricChar, FabricFloat, FabricHash, FabricInt,
  FabricPickle, FabricQuant, FabricRecord, FabricString, FabricSymbol
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { Span, SpanKind, SpanSink, TextPassSink, TextSink } from '@this/output';
import { Base64Url, FormatLimits, StringUtil } from '@this/util';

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

const kindsOf = (text, format) => Fval1Stringifier
  .spans(Fval1Parser.parseOne(text), format)
  .map((s) => `${s.kind.name}:${s.text}`);

/**
 * Makes a deterministic pseudo-random number generator: Tommy Ettinger's
 * `mulberry32` (CC0), with bryc's JavaScript arithmetic (public domain, or
 * MIT), as in the benchmark documents (see `src/tester/README.md`).
 *
 * @param {number} seed The seed.
 * @returns {() => number} A function returning floats in `[0, 1)`.
 */
function randomFrom(seed) {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('stringify()', () => {
  test.each`
    value                     | expected
    ${0}                      | ${'0.0'}
    ${-0}                     | ${'-0.0'}
    ${1}                      | ${'1.0'}
    ${1.5}                    | ${'1.5'}
    ${1e20}                   | ${'100000000000000000000.0'}
    ${-1e20}                  | ${'-100000000000000000000.0'}
    ${1e21}                   | ${'1e+21'}
    ${-1e21}                  | ${'-1e+21'}
    ${1e-7}                   | ${'1e-7'}
    ${0.000001}               | ${'0.000001'}
    ${5e-324}                 | ${'5e-324'}
    ${Infinity}               | ${'infinity'}
    ${-Infinity}              | ${'-infinity'}
    ${NaN}                    | ${'nan'}
  `('renders float $value as $expected', ({ value, expected }) => {
    const float = new FabricFloat(value);
    expect(Fval1Stringifier.stringify(float, Fval1Stringifier.COMPACT))
      .toBe(expected);
    expect(Fval1Stringifier.stringify(float, Fval1Stringifier.INDENTED))
      .toBe(expected);
  });

  test.each`
    value                     | expected
    ${123n}                   | ${'123'}
    ${-(2n ** 70n)}           | ${'-1180591620717411303424'}
  `('renders integer $value as $expected', ({ value, expected }) => {
    const int = new FabricInt(value);
    expect(Fval1Stringifier.stringify(int, Fval1Stringifier.COMPACT))
      .toBe(expected);
    expect(
      Fval1Stringifier.stringify(int, Fval1Stringifier.INDENTED))
      .toBe(expected);
  });

  test('sorts record keys by code point, not UTF-16 unit', () => {
    // U+FF5E (fullwidth tilde) is one code unit; U+1F600 is a surrogate pair
    // whose first unit (0xD83D) sorts before 0xFF5E, though the code point
    // sorts after.
    const record = new FabricRecord([['\u{1f600}', new FabricInt(1n)], ['～', new FabricInt(2n)]]);
    expect(Fval1Stringifier.stringify(record, Fval1Stringifier.COMPACT)).toBe('{"～":2,"\u{1f600}":1}');
  });

  test.each`
    key                       | expected
    ${'a'}                    | ${'a'}
    ${'Tag@1'}                | ${'Tag@1'}
    ${'com.example.Thing@2'}  | ${'com.example.Thing@2'}
    ${'x@1'}                  | ${'x@1'}
    ${'10'}                   | ${'10'}
    ${'0'}                    | ${'0'}
    ${'a'.repeat(100)}        | ${'a'.repeat(100)}
    ${'a'.repeat(101)}        | ${`"${'a'.repeat(101)}"`}
    ${'a_b'}                  | ${'a_b'}
    ${'_'}                    | ${'_'}
    ${'_1'}                   | ${'_1'}
    ${'__proto__'}            | ${'__proto__'}
    ${'_x.y_@1'}              | ${'_x.y_@1'}
    ${`a${'_'.repeat(99)}`}   | ${`a${'_'.repeat(99)}`}
    ${`a${'_'.repeat(100)}`}  | ${`"a${'_'.repeat(100)}"`}
    ${'_x.y'}                 | ${'"_x.y"'}
    ${'1_0'}                  | ${'"1_0"'}
    ${'a$b'}                  | ${'"a$b"'}
    ${'a.b'}                  | ${'"a.b"'}
    ${'com.example.Draft'}       | ${'"com.example.Draft"'}
    ${'a@0'}                  | ${'"a@0"'}
    ${'a@1.b'}                | ${'"a@1.b"'}
    ${'@sym'}                 | ${'"@sym"'}
    ${'01'}                   | ${'"01"'}
    ${'-1'}                   | ${'"-1"'}
    ${'x y'}                  | ${'"x y"'}
    ${''}                     | ${'""'}
  `('writes the key $key as $expected, in both forms', ({ key, expected }) => {
    const record = new FabricRecord([[key, new FabricInt(1n)]]);

    expect(Fval1Stringifier.stringify(record, Fval1Stringifier.COMPACT))
      .toBe(`{${expected}:1}`);
    expect(Fval1Stringifier.stringify(record, Fval1Stringifier.INDENTED))
      .toBe(`{\n  ${expected}: 1\n}`);
    expect(Fval1Parser.parseOne(`{${expected}:1}`).equals(record)).toBe(true);
  });

  test('sorts keys in the tag syntax by code point, among the others', () => {
    const record = Fval1Parser.parseOne(
      '{ b: 1, a.b@1: 2, "a.b": 3, A@1: 4, 9: 5, a: 6 }');

    expect(Fval1Stringifier.stringify(record, Fval1Stringifier.COMPACT))
      .toBe('{9:5,A@1:4,a:6,"a.b":3,a.b@1:2,b:1}');
  });

  test('escapes exactly what the manual specifies', () => {
    const string = new FabricString('a"b\\c\nd\re\tf\u{0}g\u{7f}h\u{d800}i\u{e9}j\u{1f600}');
    expect(Fval1Stringifier.stringify(string, Fval1Stringifier.COMPACT))
      .toBe('"a\\"b\\\\c\\nd\\re\\tf\\u{0}g\\u{7f}h\\u{d800}i\u{e9}j\u{1f600}"');
    expect(Fval1Stringifier.stringify(new FabricString('\x1b[0m\x1c')))
      .toBe('"\\e[0m\\u{1c}"');
  });

  describe('a string with a newline', () => {
    const indented = (string) =>
      Fval1Stringifier.stringify(new FabricString(string));

    test.each`
      label                                 | string                   | expected
      ${'one line'}                         | ${'abc\n'}               | ${'"""\nabc\n"""'}
      ${'several lines'}                    | ${'a\nb\n'}              | ${'"""\na\nb\n"""'}
      ${'no final newline'}                 | ${'a\nb'}                | ${'"""\na\nb\n-"""'}
      ${'only a newline'}                   | ${'\n'}                  | ${'"""\n\n"""'}
      ${'empty lines'}                      | ${'a\n\n\nb\n'}          | ${'"""\na\n\n\nb\n"""'}
      ${'a leading newline'}                | ${'\na'}                 | ${'"""\n\na\n-"""'}
      ${'leading and trailing whitespace'}  | ${'  a  \n b \n'}        | ${'"""\n  a  \n b \n"""'}
      ${'a line of spaces'}                 | ${'a\n   \nb\n'}         | ${'"""\na\n   \nb\n"""'}
      ${'quotes within lines'}              | ${'a "b" """c"""\n'}     | ${'"""\na "b" """c"""\n"""'}
      ${'two quotes beginning a line'}      | ${'""a\n'}               | ${'"""\n""a\n"""'}
      ${'three quotes beginning a line'}    | ${'x\n"""\n'}            | ${'""""\nx\n"""\n""""'}
      ${'quotes after a line\'s spaces'}    | ${'x\n  """"y\n'}        | ${'"""""\nx\n  """"y\n"""""'}
      ${'quotes after a tab'}               | ${'\t"""\n'}             | ${'"""\n\\t"""\n"""'}
      ${'a carriage return before the end'} | ${'a\r\nb\r\n'}          | ${'"""\na\\r\nb\\r\n"""'}
      ${'escapes'}                          | ${'a\\b\tc\x1b\u{0}\n'}  | ${'"""\na\\\\b\\tc\\e\\u{0}\n"""'}
      ${'a backslash ending the string'}    | ${'a\nb\\'}              | ${'"""\na\nb\\\\\n-"""'}
      ${'quotes beginning the first line'}  | ${'"""a\nb\n'}           | ${'""""\n"""a\nb\n""""'}
      ${'quotes beginning the last line'}   | ${'a\n""""'}             | ${'"""""\na\n""""\n-"""""'}
      ${'a dash and quotes beginning a line'} | ${'-"""\nb\n'}         | ${'""""\n-"""\nb\n""""'}
      ${'a dash and quotes after spaces'}   | ${'a\n  -""""x'}         | ${'"""""\na\n  -""""x\n-"""""'}
      ${'a dash and two quotes'}            | ${'-""a\n'}              | ${'"""\n-""a\n"""'}
      ${'a dash, a space, and quotes'}      | ${'- """\n'}            | ${'"""\n- """\n"""'}
      ${'spaces ending the string'}         | ${'a\n  '}               | ${'"""\na\n  \n-"""'}
    `('is a multi-line string when indented: $label', ({ string, expected }) => {
      expect(indented(string)).toBe(expected);
      expect(Fval1Parser.parseOne(expected).equals(new FabricString(string)))
        .toBe(true);
    });

    test('writes a string of many lines, each on a line of its own', () => {
      const count  = 200_000;
      const string = 'ab\n\n'.repeat(count);
      const text   = indented(string);

      expect(text.length).toBe(4 + (4 * count) + 3);
      expect(text.startsWith('"""\nab\n\nab\n')).toBe(true);
      expect(text.endsWith('ab\n\n"""')).toBe(true);
      expect(Fval1Parser.parseOne(text).equals(new FabricString(string)))
        .toBe(true);
    });

    test('is a single-line string when compact, and so is a string with no newline', () => {
      const compact = (string) => Fval1Stringifier.stringify(
        new FabricString(string), Fval1Stringifier.COMPACT);

      expect(compact('a\nb\n')).toBe('"a\\nb\\n"');
      expect(indented('a\rb')).toBe('"a\\rb"');
      expect(indented('a"""b')).toBe('"a\\"\\"\\"b"');
    });

    test('has its lines and closing run one level in from the line it starts on', () => {
      const value = Fval1Parser.parseOne(
        '{ a: "x\\n  y\\n", b: ["p\\n\\nq", #T@1("r\\n"), #T@1 ["s\\n"]], "k\\n": @"t\\n" }');

      expect(Fval1Stringifier.stringify(value)).toBe([
        '{',
        '  a: """',
        '    x',
        '      y',
        '    """,',
        '  b: [',
        '    """',
        '      p',
        '',
        '      q',
        '      -""",',
        '    #T@1("""',
        '      r',
        '      """),',
        '    #T@1 [',
        '      """',
        '        s',
        '        """',
        '    ]',
        '  ],',
        '  "k\\n": @"t\\n"',
        '}'
      ].join('\n'));
    });

    test('reads back as written, at each depth and in each format', () => {
      const strings = [
        'a\n', '\n', '\n\n', 'a\nb', ' a\n  b\n', 'a \n\t\n', '"""\n',
        '""""\n"""x', '\\\n', 'a\\', 'x\n\\', 'a\r\n', '\r\n\r', 'x\n   ',
        '-"""\n', 'a\n-"""', '-""""\n -"""', '-\n-', 'a\n-"""\n\n',
        '   \n', '\u{e9}\n\u{1f600}\n', '\ud800\n', '#\n--\n'
      ];

      for (const string of strings) {
        const value = new FabricString(string);

        for (const wrapped of [
          value, new FabricArray([value]),
          new FabricArray([new FabricArray([value, value])]),
          new FabricRecord([['k', value]]),
          new FabricPickle(new FabricSymbol('T@1'), value)
        ]) {
          for (const format of Fval1Stringifier.FORMATS) {
            const text = Fval1Stringifier.stringify(wrapped, format);

            expect(Fval1Parser.parseOne(text).equals(wrapped)).toBe(true);
          }
        }
      }
    });

    test('is `string` spans, a line each, with the indentation as `indent` spans', () => {
      const spans = Fval1Stringifier
        .spans(Fval1Parser.parseOne('["a\\n\\n b"]'))
        .map((s) => `${s.kind.name}:${JSON.stringify(s.text)}`);

      expect(spans).toStrictEqual([
        'delimiter:"["', 'whitespace:"\\n"', 'indent:"  "',
        'string:"\\"\\"\\""',
        'whitespace:"\\n"', 'indent:"    "', 'string:"a"',
        'whitespace:"\\n"',
        'whitespace:"\\n"', 'indent:"    "', 'string:" b"',
        'whitespace:"\\n"', 'indent:"    "', 'string:"-\\"\\"\\""',
        'whitespace:"\\n"', 'delimiter:"]"'
      ]);
    });
  });

  test('escapes unpaired surrogates, but not pairs or C1 controls', () => {
    const string = new FabricString('\u{dc00}\u{d800}x\u{d83d}\u{de00}\u{80}\u{9f}\u{d800}');
    expect(Fval1Stringifier.stringify(string)).toBe('"\\u{dc00, d800}x\u{1f600}\u{80}\u{9f}\\u{d800}"');
  });

  describe('a run of code points written as `\\u{...}`', () => {
    const text = '\x01\x02\x03';

    test.each`
    value                                            | compact                  | indented
    ${new FabricString(text)}                        | ${'"\\u{1,2,3}"'}        | ${'"\\u{1, 2, 3}"'}
    ${new FabricSymbol(text)}                        | ${'@"\\u{1,2,3}"'}       | ${'@"\\u{1, 2, 3}"'}
    ${new FabricArray([new FabricString(text)])}     | ${'["\\u{1,2,3}"]'}      | ${'[\n  "\\u{1, 2, 3}"\n]'}
    ${new FabricRecord([[text, new FabricInt(1n)]])} | ${'{"\\u{1,2,3}":1}'}    | ${'{\n  "\\u{1, 2, 3}": 1\n}'}
    ${new FabricString('\x01\n\x02\x03')}            | ${'"\\u{1}\\n\\u{2,3}"'} | ${'"""\n\\u{1}\n\\u{2, 3}\n-"""'}
    `('is one escape, compact `$compact`, indented `$indented`', ({ value, compact, indented }) => {
      expect(Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT))
        .toBe(compact);
      expect(Fval1Stringifier.stringify(value)).toBe(indented);
    });

    test('reads back as the value written', () => {
      const string = new FabricString('a\x01\x02\udc00\ud800b\x7f\x1f');

      for (const format of Fval1Stringifier.FORMATS) {
        const written = Fval1Stringifier.stringify(string, format);

        expect(Fval1Parser.parseOne(written).equals(string)).toBe(true);
      }
    });
  });

  test('lays out bytes 32 per line, spaced every 4', () => {
    const blob = new FabricBlob(new Uint8Array(38).map((b_unused, i) => i));
    expect(Fval1Stringifier.stringify(blob)).toBe('#0x[\n'
      + '  00010203 04050607 08090a0b 0c0d0e0f'
      + ' 10111213 14151617 18191a1b 1c1d1e1f\n'
      + '  20212223 2425\n]');
  });

  test.each`
  length
  ${33}
  ${100}
  ${(32 * 1024) - 1}
  ${32 * 1024}
  ${(32 * 1024) + 1}
  ${(32 * 1024) + 33}
  ${100_003}
  `('lays out a long `blob` as its lines one by one would be: $length bytes, nested', ({ length }) => {
    const bytes = new Uint8Array(length).map((b_unused, i) => (i * 7) & 0xff);
    const hex   = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
    const lines = [];

    for (let at = 0; at < hex.length; at += 64) {
      const groups = [];

      for (let g = at; g < Math.min(at + 64, hex.length); g += 8) {
        groups.push(hex.slice(g, Math.min(g + 8, at + 64)));
      }

      lines.push(`\n    ${groups.join(' ')}`);
    }

    expect(Fval1Stringifier.stringify(
      new FabricArray([new FabricBlob(bytes)])))
      .toBe(`[\n  #0x[${lines.join('')}\n  ]\n]`);
  });

  test('writes the spans of a long `blob` a line at a time, under a limit on strings lowered to a line\'s digits', () => {
    const blob = new FabricBlob(new Uint8Array(42));
    const text  = '#0x[\n  ' + '00000000 '.repeat(7) + '00000000\n'
      + '  00000000 00000000 0000\n]';

    StringUtil._testing_withMaxLength(64, () => {
      expect(Fval1Stringifier.spans(blob).map((s) => s.text).join(''))
        .toBe(text);
      expect(() => Fval1Stringifier.stringify(blob)).toThrow(
        'Cannot write the value: its text would be more than 64 UTF-16 code units.');
    });
  });

  test('writes the format prefix only in the `:prefixed` formats', () => {
    const value = Fval1Parser.parseOne('[1, 2]');

    expect(Fval1Stringifier.FORMATS).toStrictEqual([
      'compact', 'indented', 'compact:prefixed',
      'indented:prefixed'
    ]);
    expect(Fval1Stringifier.stringify(value, 'compact:prefixed')).toBe('fval1:[1,2]');
    expect(Fval1Stringifier.stringify(value, 'indented:prefixed'))
      .toBe('fval1: [\n  1,\n  2\n]');
    expect(kindsOf('1', 'indented:prefixed'))
      .toStrictEqual(['prefix:fval1:', 'whitespace: ', 'int:1']);
    expect(kindsOf('1', 'compact:prefixed'))
      .toStrictEqual(['prefix:fval1:', 'int:1']);
  });

  test('lays out a hash payload of 48 characters or fewer on one line', () => {
    const indented = (text) =>
      Fval1Stringifier.stringify(Fval1Parser.parseOne(text));
    const p48 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuv';
    const p50 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwA';

    expect(indented(`#base64[x: ${p48}]`)).toBe(`#base64[x: ${p48}]`);
    expect(indented(`#base64[x: ${p50}]`))
      .toBe(`#base64[x:\n  ${p50.slice(0, 48)}\n  ${p50.slice(48)}\n]`);
    expect(indented(`[#base64[x: ${p50}]]`))
      .toBe(`[\n  #base64[x:\n    ${p50.slice(0, 48)}\n    ${p50.slice(48)}\n  ]\n]`);
    expect(indented('#base64[x:]')).toBe('#base64[x:]');
    expect(indented('[#0x[x:]]')).toBe('[\n  #base64[x:]\n]');
  });

  test('writes a `char` as the string of just it, the same way in both forms', () => {
    for (const [value, text] of [
      [0x61, '"a"'], [0x22, '"\\""'], [0x0a, '"\\n"'], [0, '"\\u{0}"'],
      [0xd83d, '"\\u{d83d}"'], [0x1f600, '"\u{1f600}"']
    ]) {
      const c = new FabricChar(/** @type {number} */ (value));

      for (const form of [
        Fval1Stringifier.COMPACT, Fval1Stringifier.INDENTED
      ]) {
        expect(Fval1Stringifier.stringify(c, form)).toBe(`#char(${text})`);
      }
    }

    expect(kindsOf('#char("a")', 'compact')).toStrictEqual([
      'keyword:#char', 'delimiter:(', 'string:"a"', 'delimiter:)'
    ]);
  });

  test('lays out a `quant` on one line in both forms, spaced after the `:` when indented', () => {
    const value = Fval1Parser.parseOne(
      '[#quant ( epochDay : +0x2a ), #quant(x.y@2: -1_000.5e3), #quant(q: -infinity)]');

    expect(Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT))
      .toBe('[#quant(epochDay:42),#quant(x.y@2:-1000500.0),#quant(q:-infinity)]');
    expect(Fval1Stringifier.stringify(value))
      .toBe('[\n  #quant(epochDay: 42),\n  #quant(x.y@2: -1000500.0),\n  #quant(q: -infinity)\n]');
    expect(Fval1Stringifier.stringify(Fval1Parser.parseOne('#quant(x: 1)')))
      .toBe('#quant(x: 1)');
  });

  test('lays out 32 bytes or fewer on one line, spaced every 4', () => {
    const of = (n) =>
      new FabricBlob(new Uint8Array(n).map((b_unused, i) => i));
    expect(Fval1Stringifier.stringify(of(1))).toBe('#0x[00]');
    expect(Fval1Stringifier.stringify(of(5))).toBe('#0x[00010203 04]');
    expect(Fval1Stringifier.stringify(of(16)))
      .toBe('#0x[00010203 04050607 08090a0b 0c0d0e0f]');
    expect(Fval1Stringifier.stringify(of(32)))
      .toBe('#0x[00010203 04050607 08090a0b 0c0d0e0f'
        + ' 10111213 14151617 18191a1b 1c1d1e1f]');
    expect(Fval1Stringifier.stringify(of(33)))
      .toBe('#0x[\n  00010203 04050607 08090a0b 0c0d0e0f'
        + ' 10111213 14151617 18191a1b 1c1d1e1f\n  20\n]');
    expect(Fval1Stringifier.stringify(of(0))).toBe('#0x[]');
    expect(Fval1Stringifier.stringify(Fval1Parser.parseOne('[#0x[01]]')))
      .toBe('[\n  #0x[01]\n]');
  });

  test('nests indentation through a pickle', () => {
    const value = Fval1Parser.parseOne('#Donut@2 { filled: false, coated: [1, #0x[]] }');
    expect(Fval1Stringifier.stringify(value)).toBe(
      '#Donut@2 {\n  coated: [\n    1,\n    #0x[]\n  ],\n  filled: false\n}');
  });

  test.each`
    text                         | compact                    | indented
    ${'#T@1(1)'}                 | ${'#T@1(1)'}               | ${'#T@1(1)'}
    ${'#T@1(@s)'}                | ${'#T@1(@s)'}              | ${'#T@1(@s)'}
    ${'#T@1 [1, 2]'}             | ${'#T@1[1,2]'}             | ${'#T@1 [\n  1,\n  2\n]'}
    ${'#T@1{ a: 1 }'}            | ${'#T@1{a:1}'}             | ${'#T@1 {\n  a: 1\n}'}
    ${'#T@1([])'}                | ${'#T@1[]'}                | ${'#T@1 []'}
    ${'#T@1 {}'}                 | ${'#T@1{}'}                | ${'#T@1 {}'}
    ${'#T@1(#U@1 [1])'}          | ${'#T@1(#U@1[1])'}         | ${'#T@1(#U@1 [\n  1\n])'}
    ${'[#T@1(1), #U@1(2)]'}      | ${'[#T@1(1),#U@1(2)]'}     | ${'[\n  #T@1(1),\n  #U@1(2)\n]'}
    ${'#T@1 [#U@1(1)]'}          | ${'#T@1[#U@1(1)]'}         | ${'#T@1 [\n  #U@1(1)\n]'}
    ${'[[ #T@1(1)]]'}            | ${'[[#T@1(1)]]'}           | ${'[\n  [\n    #T@1(1)\n  ]\n]'}
  `('writes $text with the payload in parentheses or with its own brackets', ({ text, compact, indented }) => {
    const value = Fval1Parser.parseOne(text);

    expect(Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT))
      .toBe(compact);
    expect(Fval1Stringifier.stringify(value)).toBe(indented);
    expect(Fval1Parser.parseOne(compact).equals(value)).toBe(true);
    expect(Fval1Parser.parseOne(indented).equals(value)).toBe(true);
  });

  test('throws an argument error for an unknown format', () => {
    expect(() => Fval1Stringifier.stringify(new FabricInt(1n), 'pretty')).toThrow(FlanArgError);
  });

  test('throws an argument error for a non-value', () => {
    // @ts-expect-error: a bigint for a value, on purpose
    expect(() => Fval1Stringifier.stringify(1n)).toThrow(FlanArgError);
    // @ts-expect-error: a string for a value, on purpose
    expect(() => Fval1Stringifier.stringify('x')).toThrow(FlanArgError);
  });

  test.each`
    string            | expected
    ${'florp'}        | ${'@florp'}
    ${'Tag@1'}        | ${'@Tag@1'}
    ${'com.example.Draft'} | ${'@com.example.Draft'}
    ${'a.b.c@2'}      | ${'@a.b.c@2'}
    ${''}             | ${'@""'}
    ${'a..b'}         | ${'@"a..b"'}
    ${'a.'}           | ${'@"a."'}
    ${'a_b'}          | ${'@a_b'}
    ${'_'}            | ${'@_'}
    ${'_x.y_@1'}      | ${'@_x.y_@1'}
    ${'_.x'}          | ${'@_.x'}
    ${'1_'}           | ${'@"1_"'}
    ${'a$b'}          | ${'@"a$b"'}
    ${'sym@0'}        | ${'@"sym@0"'}
    ${'sym@01'}       | ${'@"sym@01"'}
    ${'x y'}          | ${'@"x y"'}
  `('writes the symbol of $string as $expected, which reads back', ({ string, expected }) => {
    const value = new FabricSymbol(string);
    const text  = Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT);

    expect(text).toBe(expected);
    expect(Fval1Parser.parseOne(text).equals(value)).toBe(true);
  });

  test('writes a tag that fits its syntax as it is', () => {
    const compact = (text) =>
      Fval1Stringifier.stringify(program(text), Fval1Stringifier.COMPACT);

    expect(compact('#a.b.c@2(1)')).toBe('#a.b.c@2(1)');
    expect(compact('#widget@1(1)')).toBe('#widget@1(1)');
    expect(compact('#quote@1(1)')).toBe('#quote@1(1)');
    expect(compact('#"Donut@2"(1)')).toBe('#Donut@2(1)');
    expect(compact('#"a.b@1"(1)')).toBe('#a.b@1(1)');
    expect(compact('#base64[a.b@1: AQ]')).toBe('#base64[a.b@1:AQ]');
    expect(compact('#base64["sha256": AQ]')).toBe('#base64[sha256:AQ]');
    expect(compact('#base64[widget: AQ]')).toBe('#base64[widget:AQ]');
    expect(compact('#quant("epochDay": 1)')).toBe('#quant(epochDay:1)');
    expect(compact('#quant(a.b@1: 1)')).toBe('#quant(a.b@1:1)');
  });

  test.each`
    text                          | message
    ${'#com.example.Draft {}'}       | ${'Cannot write the pickle tag `com.example.Draft` as FVAL1.'}
    ${'#"widget"(1)'}             | ${'Cannot write the pickle tag `widget` as FVAL1.'}
    ${'#"fid1"(1)'}               | ${'Cannot write the pickle tag `fid1` as FVAL1.'}
    ${'#"a.b"(1)'}                | ${'Cannot write the pickle tag `a.b` as FVAL1.'}
    ${'#"a..b"(1)'}               | ${'Cannot write the pickle tag `a..b` as FVAL1.'}
    ${'#"Odd Tag"(1)'}            | ${'Cannot write the pickle tag `Odd Tag` as FVAL1.'}
    ${'#""(1)'}                   | ${'Cannot write the pickle tag `` as FVAL1.'}
    ${'[#"x y"(1)]'}              | ${'Cannot write the pickle tag `x y` as FVAL1.'}
    ${'#base64["x-y": AQ]'}       | ${'Cannot write the hash tag `x-y` as FVAL1.'}
    ${'#base64[a.b: AQ]'}         | ${'Cannot write the hash tag `a.b` as FVAL1.'}
    ${'#0x["": ]'}               | ${'Cannot write the hash tag `` as FVAL1.'}
    ${'#quant("x-y": 1)'}        | ${'Cannot write the quant unit `x-y` as FVAL1.'}
    ${'#quant(a.b: 1)'}          | ${'Cannot write the quant unit `a.b` as FVAL1.'}
    ${'[#quant("": 1.5)]'}       | ${'Cannot write the quant unit `` as FVAL1.'}
  `('throws a runtime error writing $text', ({ text, message }) => {
    const value = program(text);

    for (const format of Fval1Stringifier.FORMATS) {
      expect(() => Fval1Stringifier.stringify(value, format))
        .toThrow(FlanRuntimeError);
      expect(() => Fval1Stringifier.stringify(value, format)).toThrow(message);
      expect(() => Fval1Stringifier.spans(value, format)).toThrow(message);
    }
  });

  test('throws a runtime error for a prefixed, unversioned tag, alone or inside a value', () => {
    const globals = new FabricPickle(new FabricSymbol('com.example.Draft'),
      new FabricRecord([['name', new FabricSymbol('florp')]]));
    const inside  = new FabricRecord([['g', new FabricArray([globals])]]);
    const message = 'Cannot write the pickle tag `com.example.Draft` as FVAL1.';

    expect(() => Fval1Stringifier.stringify(globals)).toThrow(message);
    expect(() => Fval1Stringifier.stringify(inside, Fval1Stringifier.COMPACT))
      .toThrow(message);
  });
});

describe('`blob` and `hash` values in every form', () => {
  const ALPHABET =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

  // Texts that begin a payload's base64 and could be taken for something
  // else at the start of a digits form's content.
  const PREFIXES = ['', '0x', '0X', 'base64', 'fid1', '-', '_'];
  const TAGS     = ['fid1', 'sha256', 'x', 'com.example.digest@2', 'a@1'];

  /**
   * Makes bytes whose base64 begins with the given text, and goes on with
   * random digits to a whole number of groups.
   *
   * @param {() => number} random The generator.
   * @param {string} prefix The text.
   * @returns {Uint8Array} The bytes.
   */
  function bytesStarting(random, prefix) {
    const groups = Math.floor(random() * 12);
    const length = (Math.ceil(prefix.length / 4) + groups) * 4;
    let   text   = prefix;

    while (text.length < length) {
      text += ALPHABET[Math.floor(random() * 64)];
    }

    return Base64Url.decode(text);
  }

  test('reads back as written, in each FVAL1 format and in `debug` form', () => {
    const random   = randomFrom(0x5eed);
    const failures = [];

    for (let i = 0; i < 4000; i++) {
      const blob = new FabricBlob(
        bytesStarting(random, PREFIXES[i % PREFIXES.length]));
      const tag   = new FabricSymbol(TAGS[i % TAGS.length]);

      for (const value of [blob, new FabricHash(tag, blob)]) {
        const texts = [
          ...Fval1Stringifier.FORMATS.map(
            (f) => Fval1Stringifier.stringify(value, f)),
          DebugStringifier.stringify(value),
          DebugStringifier.stringify(value, Fval1Stringifier.COMPACT)
        ];

        for (const text of texts) {
          if (!Fval1Parser.parseOne(text).equals(value)) {
            failures.push(text);
          }
        }
      }
    }

    expect(failures).toStrictEqual([]);
  });

  test('writes a hash whose payload begins with what could be a base or a tag', () => {
    const hashOf = (text) => new FabricHash(
      new FabricSymbol('fid1'), new FabricBlob(Base64Url.decode(text)));

    for (const text of ['0xAB', '0XAB', 'base64AA', 'fid1', '-_AA']) {
      const hash = hashOf(text);

      expect(Fval1Stringifier.stringify(hash, Fval1Stringifier.COMPACT))
        .toBe(`#base64[fid1:${text}]`);
      expect(Fval1Stringifier.stringify(hash)).toBe(`#base64[fid1: ${text}]`);
      expect(Fval1Parser.parseOne(`#base64[fid1:${text}]`).equals(hash))
        .toBe(true);
    }
  });
});

describe('spans()', () => {
  test('is what stringify() joins, frozen, with no newline outside whitespace', () => {
    const value = Fval1Parser.parseOne('{ a: [1, "x", #T@1(@s)], "b c": #base64[h: AQ] }');

    for (const format of Fval1Stringifier.FORMATS) {
      const spans = Fval1Stringifier.spans(value, format);

      expect(Object.isFrozen(spans)).toBe(true);
      expect(spans.every((s) => s instanceof Span)).toBe(true);
      expect(Span.textOf(spans))
        .toBe(Fval1Stringifier.stringify(value, format));
      expect(spans.every((s) => (s.kind === SpanKind.WHITESPACE) || !s.text.includes('\n')))
        .toBe(true);
    }
  });

  test('gives each piece its kind, compactly', () => {
    expect(kindsOf('{ a: [1, 2.5, "x", true, null, undefined, @s, hole, hole, hole] }', 'compact'))
      .toStrictEqual([
        'delimiter:{', 'key:a', 'punctuation::', 'delimiter:[',
        'int:1', 'punctuation:,', 'float:2.5', 'punctuation:,',
        'string:"x"', 'punctuation:,', 'boolean:true', 'punctuation:,',
        'null:null', 'punctuation:,', 'null:undefined', 'punctuation:,',
        'symbol:@s', 'punctuation:,', 'keyword:hole', 'punctuation:*',
        'int:3', 'delimiter:]', 'delimiter:}'
      ]);
    expect(kindsOf('#Tag@1(#base64[fid1: AQID])', 'compact')).toStrictEqual([
      'type:#Tag@1', 'delimiter:(', 'keyword:#base64', 'delimiter:[',
      'type:fid1', 'punctuation::', 'blob:AQID', 'delimiter:]',
      'delimiter:)'
    ]);
    expect(kindsOf('#0x[fid1:]', 'compact')).toStrictEqual([
      'keyword:#base64', 'delimiter:[', 'type:fid1', 'punctuation::',
      'delimiter:]'
    ]);
    expect(kindsOf('[#Tag@1 [1]]', 'compact')).toStrictEqual([
      'delimiter:[', 'type:#Tag@1', 'delimiter:[',
      'int:1', 'delimiter:]', 'delimiter:]'
    ]);
    expect(kindsOf('[#0x[0102], #EpochDay@1(7), #0x[]]', 'compact')).toStrictEqual([
      'delimiter:[', 'keyword:#0x', 'delimiter:[', 'blob:0102',
      'delimiter:]', 'punctuation:,', 'type:#EpochDay@1', 'delimiter:(',
      'int:7', 'delimiter:)', 'punctuation:,', 'keyword:#0x',
      'delimiter:[', 'delimiter:]', 'delimiter:]'
    ]);
    expect(kindsOf('[#quant(epochDay: 7), #quant(x: -1.5)]', 'compact')).toStrictEqual([
      'delimiter:[', 'keyword:#quant', 'delimiter:(', 'type:epochDay',
      'punctuation::', 'int:7', 'delimiter:)', 'punctuation:,',
      'keyword:#quant', 'delimiter:(', 'type:x', 'punctuation::',
      'float:-1.5', 'delimiter:)', 'delimiter:]'
    ]);
    expect(kindsOf('{ "a b": 1 }', 'compact'))
      .toStrictEqual(['delimiter:{', 'key:"a b"', 'punctuation::', 'int:1', 'delimiter:}']);
    expect(kindsOf('{ a.b@1: 1 }', 'compact'))
      .toStrictEqual(['delimiter:{', 'key:a.b@1', 'punctuation::', 'int:1', 'delimiter:}']);
  });

  test('gives each piece its kind, indented', () => {
    expect(kindsOf('{ a: [hole, hole], b: #base64[h: AQ] }', 'indented'))
      .toStrictEqual([
        'delimiter:{', 'whitespace:\n', 'indent:  ', 'key:a',
        'punctuation::', 'whitespace: ', 'delimiter:[', 'whitespace:\n',
        'indent:    ', 'keyword:hole', 'whitespace: ', 'punctuation:*',
        'whitespace: ', 'int:2', 'whitespace:\n', 'indent:  ',
        'delimiter:]', 'punctuation:,', 'whitespace:\n', 'indent:  ',
        'key:b', 'punctuation::', 'whitespace: ',
        'keyword:#base64', 'delimiter:[', 'type:h',
        'punctuation::', 'whitespace: ', 'blob:AQ', 'delimiter:]',
        'whitespace:\n', 'delimiter:}'
      ]);
    expect(kindsOf('#0x[0102030405]', 'indented')).toStrictEqual([
      'keyword:#0x', 'delimiter:[', 'blob:01020304',
      'whitespace: ', 'blob:05', 'delimiter:]'
    ]);
    expect(kindsOf('#0x[]', 'indented')).toStrictEqual([
      'keyword:#0x', 'delimiter:[', 'delimiter:]'
    ]);
    expect(kindsOf('#base64[h:]', 'indented')).toStrictEqual([
      'keyword:#base64', 'delimiter:[', 'type:h',
      'punctuation::', 'delimiter:]'
    ]);
    expect(kindsOf(`#0x[${'01'.repeat(33)}]`, 'indented'))
      .toStrictEqual([
        'keyword:#0x', 'delimiter:[', 'whitespace:\n',
        'indent:  ',
        ...Array(7).fill(['blob:01010101', 'whitespace: ']).flat(),
        'blob:01010101', 'whitespace:\n', 'indent:  ', 'blob:01',
        'whitespace:\n', 'delimiter:]'
      ]);
    expect(kindsOf('#Unavailable@1 { reason: "pending" }', 'indented'))
      .toStrictEqual([
        'type:#Unavailable@1', 'whitespace: ', 'delimiter:{', 'whitespace:\n',
        'indent:  ', 'key:reason', 'punctuation::', 'whitespace: ',
        'string:"pending"', 'whitespace:\n', 'delimiter:}'
      ]);
    expect(kindsOf('#quant(a.b@1: nan)', 'indented')).toStrictEqual([
      'keyword:#quant', 'delimiter:(', 'type:a.b@1', 'punctuation::',
      'whitespace: ', 'float:nan', 'delimiter:)'
    ]);
    expect(kindsOf('{ q: #quant(x: -0.0) }', 'indented')).toStrictEqual([
      'delimiter:{', 'whitespace:\n', 'indent:  ', 'key:q', 'punctuation::',
      'whitespace: ', 'keyword:#quant', 'delimiter:(', 'type:x',
      'punctuation::', 'whitespace: ', 'float:-0.0', 'delimiter:)',
      'whitespace:\n', 'delimiter:}'
    ]);
    expect(kindsOf('#T@1(1)', 'indented')).toStrictEqual([
      'type:#T@1', 'delimiter:(', 'int:1', 'delimiter:)'
    ]);
    expect(kindsOf('#T@1 { a: 1 }', 'indented')).toStrictEqual([
      'type:#T@1', 'whitespace: ', 'delimiter:{', 'whitespace:\n',
      'indent:  ', 'key:a', 'punctuation::', 'whitespace: ', 'int:1',
      'whitespace:\n', 'delimiter:}'
    ]);
  });

  test('throws an argument error for an unknown format', () => {
    expect(() => Fval1Stringifier.spans(Fval1Parser.parseOne('1'), 'florp'))
      .toThrow(FlanArgError);
  });
});

describe('the tag size limits, on output', () => {
  // Ten components, a 100-character component, and a ten-digit version are
  // each at a limit; one more of any is past it.
  const name  = (n) => 'a'.repeat(n);
  const parts = (n) => Array.from({ length: n }, () => 'a').join('.');

  test.each`
    label                         | text                  | bare
    ${'ten components'}           | ${`${parts(10)}@1`}   | ${true}
    ${'eleven components'}        | ${`${parts(11)}@1`}   | ${false}
    ${'100 characters'}           | ${name(100)}          | ${true}
    ${'101 characters'}           | ${name(101)}          | ${false}
    ${'a 101-character prefix'}   | ${`${name(101)}.b@1`} | ${false}
    ${'a ten-digit version'}      | ${'a@1234567890'}     | ${true}
    ${'an eleven-digit version'}  | ${'a@12345678901'}    | ${false}
  `('writes a record key of $label quoted only past a limit', ({ text, bare }) => {
    const record = new FabricRecord([[text, new FabricInt(1n)]]);

    for (const format of Fval1Stringifier.FORMATS) {
      const out = Fval1Stringifier.stringify(record, format);
      expect(out.includes(bare ? text : `"${text}"`)).toBe(true);
      expect(out.includes('"')).toBe(!bare);
      expect(Fval1Parser.parseOne(out).equals(record)).toBe(true);
    }
  });

  test.each`
    label                         | text                  | bare
    ${'ten components'}           | ${parts(10)}          | ${true}
    ${'eleven components'}        | ${parts(11)}          | ${false}
    ${'100 characters'}           | ${name(100)}          | ${true}
    ${'101 characters'}           | ${name(101)}          | ${false}
    ${'a 101-character middle'}   | ${`a.${name(101)}.b`} | ${false}
    ${'a ten-digit version'}      | ${'a@1234567890'}     | ${true}
    ${'an eleven-digit version'}  | ${'a@12345678901'}    | ${false}
  `('writes a symbol of $label quoted only past a limit', ({ text, bare }) => {
    const value = new FabricSymbol(text);
    const out   = Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT);

    expect(out).toBe(bare ? `@${text}` : `@"${text}"`);
    expect(Fval1Parser.parseOne(out).equals(value)).toBe(true);
  });

  test.each`
    label                         | text
    ${'eleven components'}        | ${`${parts(11)}@1`}
    ${'a 101-character name'}     | ${`${name(101)}@1`}
    ${'an eleven-digit version'}  | ${'a@12345678901'}
  `('throws a runtime error writing a pickle tag of $label', ({ text }) => {
    const value = program(`#"${text}"(1)`);

    expect(() => Fval1Stringifier.stringify(value))
      .toThrow(`Cannot write the pickle tag \`${text}\` as FVAL1.`);
  });

  test('throws a runtime error writing a hash tag past a limit', () => {
    const value = program(`#base64["${name(101)}": AQ]`);

    expect(() => Fval1Stringifier.stringify(value))
      .toThrow(`Cannot write the hash tag \`${name(101)}\` as FVAL1.`);
    expect(Fval1Stringifier.stringify(
      program(`#base64[${name(100)}: AQ]`), Fval1Stringifier.COMPACT))
      .toBe(`#base64[${name(100)}:AQ]`);
  });
});

describe('nesting depth', () => {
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

  const ONE      = FabricInt.from(1);
  const QUANT    = new FabricQuant(new FabricSymbol('x'), ONE);
  const array    = (v) => new FabricArray([v]);
  const record   = (v) => new FabricRecord([['a', v]]);
  const pickle   = (v) => new FabricPickle(TAG, v);

  // Each row's `make` is `levels` levels.
  test.each`
    label                                | make                                | levels
    ${'arrays'}                          | ${array}                            | ${1}
    ${'records'}                         | ${record}                           | ${1}
    ${'pickles, scalar payload'}         | ${pickle}                           | ${1}
    ${'pickles, array payload'}          | ${(v) => pickle(array(v))}          | ${2}
    ${'mixed'}                           | ${(v) => array(record(pickle(v)))}   | ${3}
  `('$label: written at the limit, in every format, and a runtime error one level past it', ({ make, levels }) => {
    const count   = Math.floor(MAX / levels);
    const atLimit = nest(make, ONE, count);
    const past    = nest(array, atLimit, (MAX - (count * levels)) + 1);

    for (const format of Fval1Stringifier.FORMATS) {
      const text = Fval1Stringifier.stringify(atLimit, format);

      expect(Fval1Parser.parseOne(text).equals(atLimit)).toBe(true);
      expect(Fval1Stringifier.spans(atLimit, format).map((sp) => sp.text).join(''))
        .toBe(text);
      expect(() => Fval1Stringifier.stringify(past, format))
        .toThrow(FlanRuntimeError);
      expect(() => Fval1Stringifier.stringify(past, format)).toThrow(TOO_DEEP);
      expect(() => Fval1Stringifier.spans(past, format)).toThrow(TOO_DEEP);
    }
  });

  test('counts a `quant` as no level, as a scalar', () => {
    const atLimit = nest(array, QUANT, MAX);

    for (const format of Fval1Stringifier.FORMATS) {
      expect(Fval1Parser.parseOne(Fval1Stringifier.stringify(atLimit, format))
        .equals(atLimit)).toBe(true);
      expect(() => Fval1Stringifier.stringify(array(atLimit), format))
        .toThrow(TOO_DEEP);
    }
  });

  test('closes levels as it goes: siblings each reach the limit', () => {
    const sibling = nest(array, ONE, MAX - 1);
    const value   = new FabricRecord([['a', sibling], ['b', sibling]]);

    expect(Fval1Parser.parseOne(Fval1Stringifier.stringify(value))
      .equals(value)).toBe(true);
    expect(() => Fval1Stringifier.stringify(
      new FabricRecord([['a', sibling], ['b', array(sibling)]])))
      .toThrow(TOO_DEEP);
  });

  test('throws a runtime error for a value far past the limit as quickly', () => {
    expect(() => Fval1Stringifier.stringify(nest(array, ONE, 100_000)))
      .toThrow(TOO_DEEP);
  });
});

describe('write()', () => {
  const VALUES = [
    '1', '"x\\ny"', '[]', '[1, [2, hole * 3, 4], { a: @b }]',
    '#Thing@1 { z: 1.0, a: [#0x[0102], #base64[fid1: AAAA]] }',
    `#0x[${'ab'.repeat(100)}]`
  ];

  test.each(Fval1Stringifier.FORMATS)('writes into a sink what `stringify()` and `spans()` make, in format %s', (format) => {
    for (const text of VALUES) {
      const value  = Fval1Parser.parseOne(text);
      const whole  = new TextSink();
      const spans  = new SpanSink();
      const passed = [];
      const pass   =
        new TextPassSink((t) => passed.push(t), { batchLength: 5 });

      Fval1Stringifier.write(value, format, whole);
      Fval1Stringifier.write(value, format, spans);
      Fval1Stringifier.write(value, format, pass);
      pass.end();

      expect(whole.text).toBe(Fval1Stringifier.stringify(value, format));
      expect(spans.spans).toStrictEqual(Fval1Stringifier.spans(value, format));
      expect(passed.join('')).toBe(whole.text);
    }
  });

  test('checks its format', () => {
    expect(() => Fval1Stringifier.write(new FabricInt(1n), 'florp', new TextSink()))
      .toThrow(FlanArgError);
  });

  test('has written the text before the point of failure, through a sink that passes it on', () => {
    // The most levels FVAL1 reads, in one more.
    const max  = FormatLimits.MAX_DEPTH;
    const deep = new FabricArray(
      [Fval1Parser.parseOne(`${'['.repeat(max)}${']'.repeat(max)}`)]);

    const passed = [];
    const pass   = new TextPassSink((t) => passed.push(t), { batchLength: 64 });

    expect(() => Fval1Stringifier.write(deep, 'compact', pass))
      .toThrow(FlanRuntimeError);
    pass.flush();
    expect(passed.join('')).toBe('['.repeat(FormatLimits.MAX_DEPTH));

    const tagged = [];
    const out    = new TextPassSink((t) => tagged.push(t));

    expect(() => Fval1Stringifier.write(program('[1, #"Odd Tag"(2)]'),
      'compact', out)).toThrow(FlanRuntimeError);
    out.flush();
    expect(tagged.join('')).toBe('[1,');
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

    for (const format of Fval1Stringifier.FORMATS) {
      expect(() => Fval1Stringifier.stringify(value, format))
        .toThrow(FlanRuntimeError);
      expect(() => Fval1Stringifier.stringify(value, format))
        .toThrow(`Cannot write a value of class \`${className}\` as FVAL1.`);
    }
  });

  describe('indent', () => {
    const value = Fval1Parser.parseOne('{ a: [1, "x"], b: #0x[01] }');

    test.each`
      indent | text
      ${1}   | ${'{\n a: [\n  1,\n  "x"\n ],\n b: #0x[01]\n}'}
      ${2}   | ${'{\n  a: [\n    1,\n    "x"\n  ],\n  b: #0x[01]\n}'}
      ${4}   | ${'{\n    a: [\n        1,\n        "x"\n    ],\n    b: #0x[01]\n}'}
    `('indents by $indent', ({ indent, text }) => {
      expect(Fval1Stringifier.stringify(value, 'indented', indent))
        .toBe(text);
      expect(Fval1Stringifier.spans(value, 'indented', indent)
        .map((s) => s.text).join('')).toBe(text);

      const out = new TextSink();

      Fval1Stringifier.write(value, 'indented', out, indent);
      expect(out.text).toBe(text);
    });

    test('defaults to 2, and is the same with the prefix', () => {
      expect(Fval1Stringifier.DEFAULT_INDENT).toBe(2);
      expect(Fval1Stringifier.stringify(value, 'indented'))
        .toBe(Fval1Stringifier.stringify(value, 'indented', 2));
      expect(Fval1Stringifier.stringify(value, 'indented:prefixed', 3))
        .toBe(`fval1: ${Fval1Stringifier.stringify(value, 'indented', 3)}`);
    });

    test('indents a multi-line string by the level', () => {
      const multi = Fval1Parser.parseOne('["""\none\ntwo\n"""]');

      expect(Fval1Stringifier.stringify(multi, 'indented', 3))
        .toBe('[\n   """\n      one\n      two\n      """\n]');
    });

    test('means nothing to the compact form', () => {
      expect(Fval1Stringifier.stringify(value, 'compact', 7))
        .toBe(Fval1Stringifier.stringify(value, 'compact'));
    });

    test.each([0, -1, 1.5, NaN])('throws for %p', (indent) => {
      expect(() => Fval1Stringifier.stringify(value, 'indented', indent))
        .toThrow(FlanArgError);
    });
  });
});
