import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import {
  BaseFabricValue, FabricArray, FabricFunction, FabricIota
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError, FlanSyntaxError } from '@this/error';
import { FlanAst, FreeVariables, Literal } from '@this/flan-ast';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { Fid1 } from '@this/hash-fid1';
import { Sha256 } from '@this/sha256';
import { spanText, withSpanText } from 'flan-tester/unit/spanText.js';

import { Environment } from '#p/Environment';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/**
 * Parses the text of an expression, from a source named `test`, and prepares
 * it for evaluation; a runtime error from it says, in its message, what text
 * its span covers (see `withSpanText()`).
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof coreVat.prepareExpression>} The prepared
 *   expression, as `withSpanText()` wraps it.
 */
const prepare = (text) => withSpanText(text,
  coreVat.prepareExpression(FlanParser.parseExpression(text, 'test')));

const env = (text) => new Vat(ImportSources.CORE).globalEnvironment
  .with('value', Fval1Parser.parseOne(text));

const evaluate = (expr, text) =>
  prepare(expr).evaluate(env(text));

/**
 * Parses a list of statements (a block without braces) which are all
 * expressions.
 *
 * @param {string} text The statements.
 * @returns {Array<*>} The expressions.
 */
const expressionsOf = (text) =>
  /** @type {Array<*>} */ (FlanParser.parseBlock(text).statements);

/**
 * Gets the name of the variable an expression begins with.
 *
 * @param {*} expression The expression's node.
 * @returns {string} The name.
 */
const variableName = (expression) => rootOf(expression).id;

/**
 * Gets the length of the chain of calls an expression is: how many forms
 * (getter calls, method calls, bracket forms, calls) apply, one after
 * another, to the expression's root (see {@link rootOf}).
 *
 * @param {*} node The expression's node.
 * @returns {number} The count.
 */
const chainLength = (node) =>
  ((node.kind === 'call')
    ? 1 + chainLength(node.target)
    : 0);

/**
 * Gets the root of the chain of calls an expression is: the node which the
 * first form applies to, or the expression itself if no form applies.
 *
 * @param {*} node The expression's node.
 * @returns {*} The root.
 */
const rootOf = (node) =>
  ((node.kind === 'call')
    ? rootOf(node.target)
    : node);

beforeAll(async () => {
  BaseFabricValue.registerHashAlgorithm(Fid1);
  await Sha256.init();
});

describe('parse()', () => {
  test('accepts whitespace between tokens', () => {
    expect(chainLength(FlanParser.parseExpression(' value [ 1 ] . length '))).toBe(2);
  });

  test.each([
    [''],
    [';'],
    ['fval1: 1'],
    ['[a@b]'],
    ['value.'],
    ['value['],
    ['value.1'],
    ['value 1'],
    ['a@b'],
    ['value.1abc'],
    ['value[1 2]']
  ])('throws a syntax error for %s', (text) => {
    expect(() => FlanParser.parseExpression(text)).toThrow(FlanSyntaxError);
  });

  test.each`
    text          | message
    ${''}         | ${'1:1: Expected an expression.'}
    ${';'}        | ${'1:1: Unexpected token `;`; expected an expression.'}
    ${'fval1: 1'} | ${'1:1: Cannot use the format prefix `fval1:` in an expression.'}
    ${'fval1:1'}  | ${'1:1: Cannot use the format prefix `fval1:` in an expression.'}
    ${'fval2: 1'} | ${'1:1: Cannot use the format prefix `fval2:` in an expression.'}
    ${'[a@b]'}    | ${'1:2: Not an identifier: `a@b`.'}
    ${'[Tag@1]'}  | ${'1:2: Not an identifier: `Tag@1`.'}
    ${'[1e400]'}  | ${'1:2: Number out of range: `1e400`.'}
    ${'1e-400'}   | ${'1:1: Number out of range: `1e-400`.'}
    ${'[1,'}      | ${'1:4: Expected a value.'}
    ${'value.'}   | ${'1:7: Expected an identifier or a string.'}
    ${'value.1'}  | ${'1:7: Unexpected token `1`; expected an identifier or a string.'}
    ${'value[]'}  | ${'1:7: Unexpected token `]`; expected an expression.'}
    ${'value['}   | ${'1:7: Expected an expression.'}
    ${'value[a'}  | ${'1:8: Expected `]`.'}
    ${'value[1 2]'} | ${'1:9: Unexpected token `2`; expected `]`.'}
    ${'value 1'}  | ${'1:7: Unexpected token `1` after the expression.'}
  `('reports $message for $text', ({ text, message }) => {
    expect(() => FlanParser.parseExpression(text)).toThrow(message);
  });
});

describe('a list of statements (`FlanParser.parseBlock()`)', () => {
  test('parses `;`-separated expressions, trailing `;` allowed', () => {
    expect(expressionsOf('value').map((e) => chainLength(e)))
      .toStrictEqual([0]);
    expect(expressionsOf('value.class; value[1]').map((e) => chainLength(e)))
      .toStrictEqual([1, 1]);
    expect(expressionsOf('value.class;value[1][2];').map((e) => chainLength(e)))
      .toStrictEqual([1, 2]);
    expect(expressionsOf(' value ; value ; ').length).toBe(2);
  });

  test('does not split on a `;` inside a string literal', () => {
    const list = expressionsOf('value["a;b"]; value.class');

    expect(list.length).toBe(2);
    expect(coreVat.prepareExpression(list[0]).evaluate(env('{ "a;b": 5 }')).value)
      .toBe(5n);
  });

  test('throws a syntax error for an empty element, with a location', () => {
    expect(() => expressionsOf(';value'))
      .toThrow('1:1: Unexpected token `;`; expected an expression.');
    expect(() => expressionsOf('value;;value'))
      .toThrow('1:7: Unexpected token `;`; expected an expression.');
    expect(() => expressionsOf('value;;'))
      .toThrow('1:7: Unexpected token `;`; expected an expression.');
    expect(() => expressionsOf('value.class; value['))
      .toThrow('1:20: Expected an expression.');
    expect(() => expressionsOf('value value'))
      .toThrow('1:7: Unexpected token `value`; expected an expression operator or end of statement.');
  });

  test('`parse()` takes exactly one expression', () => {
    expect(() => FlanParser.parseExpression('value; value'))
      .toThrow('Unexpected token `;` after the expression.');
  });
});

describe('line breaks in a list of statements', () => {
  /**
   * Parses a list and gets the text of each expression's result, compact.
   *
   * @param {string} text The list.
   * @returns {Array<string>} The results.
   */
  const results = (text) => spanText(text, () =>
    /** @type {Array<*>} */ (FlanParser.parseBlock(text, 'test')
      .statements).map((e) =>
      Fval1Stringifier.stringify(coreVat.prepareExpression(e).evaluate(env('{ a: [1, 2], b: "xy" }')),
        Fval1Stringifier.COMPACT)));

  test.each`
    text                                    | expected
    ${'value["a"]\nvalue["b"]'}             | ${['[1,2]', '"xy"']}
    ${'value["a"]\r\nvalue["b"]'}           | ${['[1,2]', '"xy"']}
    ${'value["a"]\rvalue["b"]'}             | ${['[1,2]', '"xy"']}
    ${'value["a"]\n\n\nvalue["b"]'}         | ${['[1,2]', '"xy"']}
    ${'\n// c\nvalue.size\n\n// d\n'}       | ${['2']}
    ${'value.size; value.class.name\nvalue["b"]'} | ${['2', '@Record', '"xy"']}
    ${'value.size;\nvalue.class.name'}            | ${['2', '@Record']}
    ${'value.size // c\nvalue.class.name'}        | ${['2', '@Record']}
  `('a line break ends an expression: $text', ({ text, expected }) => {
    expect(results(text)).toStrictEqual(expected);
  });

  test.each`
    text                    | expected
    ${'value\n[1, 2]'}      | ${['{a:[1,2],b:"xy"}', '[1,2]']}
    ${'value\n["b"]'}       | ${['{a:[1,2],b:"xy"}', '["b"]']}
    ${'value["a"]\n(3)'}    | ${['[1,2]', '3']}
  `('a line that begins with `[` or `(` begins a new expression: $text', ({ text, expected }) => {
    expect(results(text)).toStrictEqual(expected);
  });

  test('a `(` on the line after a method name is not its call', () => {
    expect(expressionsOf('value.hash\n(@fid1)').length).toBe(2);
    expect(() => results('value.hash // c\n(@fid1)'))
      .toThrow('`value.hash`: Cannot get `.hash` of a value of class `Record`.');
  });

  test.each`
    text                                       | expected
    ${'value["a"][\n0\n]'}                     | ${['1']}
    ${'(value\n["b"]\n.length)'}               | ${['2']}
    ${'[\n1,\n(value\n.size)\n]'}              | ${['[1,2]']}
    ${'{\nn: (value\n["b"])\n}'}               | ${['{n:"xy"}']}
    ${'#T@1(\nvalue\n.size\n)'}                | ${['#T@1(2)']}
    ${'#EpochDay@1(\nvalue.size\n)'}          | ${['#EpochDay@1(2)']}
    ${'#T@1 [\n1\n]'}                          | ${['#T@1[1]']}
    ${'value.hash(\n@fid1\n).blob.length'}  | ${['32']}
    ${'value /* a\nb */ .size'}                | ${['2']}
    ${'[...\nvalue\n["a"]\n, 3\n]'}            | ${['[1,2,3]']}
    ${'{\n...\nvalue\n,\nc: 1\n}'}            | ${['{a:[1,2],b:"xy",c:1}']}
    ${'[...value["a"]\n]\n[...[]]'}           | ${['[1,2]', '[]']}
    ${'[\nvalue["b"]\n,\nvalue\n.size\n]'}     | ${['["xy",2]']}
    ${'{ a: value\n["b"], b: "x"\n.length\n}'} | ${['{a:"xy",b:1}']}
    ${'[hole *\nvalue.size\n]'}               | ${['[hole*2]']}
    ${'value["a"][\n[0, 1]\n[1]\n]'}           | ${['2']}
    ${'value["a"]."op []"(\n[1, 0]\n[1]\n)'}   | ${['1']}
    ${'value["a"]."op []"(\n[0]\n[0]\n)\nvalue.size'} | ${['1', '2']}
    ${'value["a"]."op []"(\n...\n[1]\n)\nvalue.size'} | ${['2', '2']}
  `('a line break inside a delimiter or a block comment is whitespace: $text', ({ text, expected }) => {
    expect(results(text)).toStrictEqual(expected);
  });

  test.each`
    text                      | message
    ${'value\n.size'}         | ${'2:1: Unexpected token `.`; expected an expression.'}
    ${'[1, 2]\n.length'}      | ${'2:1: Unexpected token `.`; expected an expression.'}
    ${'value.\nsize'}         | ${'1:7: Expected an identifier or a string.'}
    ${'value. // c\nsize'}    | ${'1:12: Expected an identifier or a string.'}
    ${'#T@1\n(1)'}            | ${'1:5: Expected `(`, `[`, or `{`.'}
    ${'#(@T@1)\n(1)'}         | ${'1:8: Expected `(`, `[`, or `{`.'}
    ${'#0x\n[00]'}            | ${'1:4: Expected `[`.'}
    ${'value\n)'}             | ${'2:1: Unmatched `)`.'}
    ${'...value'}             | ${'1:1: Unexpected token `...`; expected an expression.'}
    ${'value\n...value'}      | ${'2:1: Unexpected token `...`; expected an expression.'}
  `('an expression incomplete at a line break is an error there: $text', ({ text, message }) => {
    expect(() => expressionsOf(text)).toThrow(message);
  });

  test.each`
    text                   | message
    ${'value;\n;value'}    | ${'2:1: Unexpected token `;`; expected an expression.'}
    ${'value\n;value'}     | ${'2:1: Unexpected token `;`; expected an expression.'}
    ${'value\n;'}          | ${'2:1: Unexpected token `;`; expected an expression.'}
    ${';\nvalue'}          | ${'1:1: Unexpected token `;`; expected an expression.'}
    ${';'}                 | ${'1:1: Unexpected token `;`; expected an expression.'}
  `('a `;` must follow an expression on its line: $text', ({ text, message }) => {
    expect(() => expressionsOf(text)).toThrow(message);
  });

  test.each`
    text
    ${''}
    ${'\n\n'}
    ${'// c\n'}
  `('a list may have no statements: $text', ({ text }) => {
    expect(expressionsOf(text)).toStrictEqual([]);
  });

  test.each`
    text                         | message
    ${'value value'}             | ${'1:7: Unexpected token `value`; expected an expression operator or end of statement.'}
    ${'value /* c */ value'}     | ${'1:15: Unexpected token `value`; expected an expression operator or end of statement.'}
    ${'(value\nvalue)'}          | ${'2:1: Unexpected token `value`; expected `)`.'}
    ${'value.f(value\nvalue)'}   | ${'2:1: Unexpected token `value`; expected `,` or `)`.'}
    ${'value[value\nvalue]'}     | ${'2:1: Unexpected token `value`; expected `]`.'}
  `('two expressions on one line need a `;`: $text', ({ text, message }) => {
    expect(() => expressionsOf(text)).toThrow(message);
  });

  test('takes parentheses as syntax only, in a chain', () => {
    const text = 'value["a"]\r\n( value\n.size ) /* c\r */ .class\n["b"]\n(1);2';
    const list = expressionsOf(text);

    // `( value.size ).class` is one chain.
    expect(list.map((e) => chainLength(e))).toStrictEqual([1, 2, 0, 0, 0]);
  });

  test('`parse()` takes a line break as whitespace', () => {
    expect(chainLength(FlanParser.parseExpression('value\n["a"]\n.length'))).toBe(2);
    expect(chainLength(FlanParser.parseExpression('value.hash\n(@fid1)'))).toBe(1);
  });
});

describe('literals', () => {
  test.each`
    text                               | typeName       | count
    ${'1'}                             | ${'int'}       | ${0}
    ${'-42'}                           | ${'int'}       | ${0}
    ${'1.5'}                           | ${'float'}     | ${0}
    ${'"abc"'}                         | ${'string'}    | ${0}
    ${'true'}                          | ${'boolean'}   | ${0}
    ${'null'}                          | ${'null'}      | ${0}
    ${'undefined'}                     | ${'undefined'} | ${0}
    ${'@sym'}                          | ${'symbol'}    | ${0}
    ${'[1, 2]'}                        | ${'array'}     | ${0}
    ${'{ a: 1 }'}                      | ${'record'}    | ${0}
    ${'#T@1(2)'}                       | ${'pickle'}    | ${0}
    ${'#EpochDay@1(7)'}                | ${'pickle'}    | ${0}
    ${'#0x [0102]'}                 | ${'blob'}      | ${0}
    ${'#base64 [x: AAEC]'}          | ${'hash'}      | ${0}
    ${'[1, 2].length'}                 | ${'int'}       | ${1}
    ${'"漢字".displayWidth'}            | ${'int'}       | ${1}
    ${'{ a: [1] }["a"][0]'}            | ${'int'}       | ${2}
    ${'#T@1 { x: 2 }.payload["x"]'}    | ${'int'}     | ${2}
    ${'#0x [0102].hash(@fid1)'}     | ${'hash'}      | ${1}
    ${'[1].hash(@fid1)'}          | ${'hash'}      | ${1}
    ${'1 .class'}                      | ${'object'}    | ${1}
    ${'1.0 .class'}                     | ${'object'}    | ${1}
    ${' /* c */ [ 1 /* d */ ] .length '} | ${'int'}     | ${1}
  `('parses $text as a literal with $count form(s) applied', ({ text, typeName, count }) => {
    const expression = FlanParser.parseExpression(text);

    expect(rootOf(expression).kind).toBe('literal');
    expect(chainLength(expression)).toBe(count);
    expect(coreVat.prepareExpression(expression).evaluate(env('"ignored"')).typeName).toBe(typeName);
  });

  test.each`
    text                         | plain                    | result
    ${'(1).class.name'}          | ${'1 .class.name'}       | ${'@Int'}
    ${'(-42).class.name'}        | ${'-42 .class.name'}     | ${'@Int'}
    ${'(1.5).class.name'}        | ${'1.5 .class.name'}     | ${'@Float'}
    ${'((1)).class.name'}        | ${'1 .class.name'}       | ${'@Int'}
    ${'(((1))).class.name'}      | ${'1 .class.name'}       | ${'@Int'}
    ${'(1)'}                     | ${'1'}                   | ${'1'}
    ${'( 1 )'}                   | ${'1'}                   | ${'1'}
    ${'( /* c */ 1 /* d */ )'}   | ${'1'}                   | ${'1'}
    ${'(value["a"]).length'}     | ${'value["a"].length'}   | ${'2'}
    ${'((value)["a"])[1]'}       | ${'value["a"][1]'}       | ${'2'}
    ${'(value["a"][0]).class.name'} | ${'value["a"][0].class.name'} | ${'@Int'}
    ${'([1, 2].length).class.name'} | ${'[1, 2].length.class.name'} | ${'@Int'}
    ${'(value).class.name'}      | ${'value.class.name'}    | ${'@Record'}
    ${'("x".displayWidth)'}      | ${'"x".displayWidth'}    | ${'1'}
  `('parses $text as $plain: parentheses are syntax only',
    ({ text, plain, result }) => {
      const expression = FlanParser.parseExpression(text);

      expect(FlanAst.withoutSpans(expression)
        .equals(FlanAst.withoutSpans(FlanParser.parseExpression(plain))))
        .toBe(true);
      expect(chainLength(expression))
        .toBe(chainLength(FlanParser.parseExpression(plain)));
      expect(coreVat.prepareExpression(expression).evaluate(env('{ a: [1, 2] }'))
        .equals(Fval1Parser.parseOne(result))).toBe(true);
    });

  test.each`
    text          | message
    ${'()'}       | ${'1:2: Unexpected token `)`; expected an expression.'}
    ${'(1; 2)'}   | ${'1:3: Unexpected token `;`; expected `)`.'}
    ${'(1'}       | ${'1:3: Expected `)`.'}
    ${'1)'}       | ${'1:2: Unmatched `)`.'}
    ${'('}        | ${'1:2: Expected an expression.'}
    ${'(1).'}     | ${'1:5: Expected an identifier or a string.'}
    ${'((1)'}     | ${'1:5: Expected `)`.'}
    ${'(1))'}     | ${'1:4: Unmatched `)`.'}
    ${'1]'}       | ${'1:2: Unmatched `]`.'}
    ${'[1]]'}     | ${'1:4: Unmatched `]`.'}
    ${'{ a: 1 }}'} | ${'1:9: Unmatched `}`.'}
    ${'(1]'}      | ${'1:3: Unexpected token `]`; expected `)`.'}
    ${'[1)'}      | ${'1:3: Unexpected token `)`; expected `,` or `]`.'}
    ${')'}        | ${'1:1: Unmatched `)`.'}
    ${'1 ?? ]'}   | ${'1:6: Unmatched `]`.'}
    ${'[1, )'}    | ${'1:5: Unexpected token `)`; expected a value.'}
  `('throws a syntax error for $text: $message', ({ text, message }) => {
    expect(() => FlanParser.parseExpression(text)).toThrow(FlanSyntaxError);
    expect(() => FlanParser.parseExpression(text)).toThrow(message);
  });

  test('a parenthesized variable is a reference; a literal is not', () => {
    expect(FreeVariables.of(FlanParser.parseExpression('(value).class'))).toStrictEqual(['value']);
    expect(FreeVariables.of(FlanParser.parseExpression('((x["a"]))'))).toStrictEqual(['x']);
    expect(FreeVariables.of(FlanParser.parseExpression('(1).class'))).toStrictEqual([]);
    expect(FreeVariables.of(FlanParser.parseExpression('value'))).toStrictEqual(['value']);
    expect(FreeVariables.of(FlanParser.parseExpression('[1]'))).toStrictEqual([]);
    expect(prepare('((1))').evaluate(coreVat.globalEnvironment).value).toBe(1n);
    expect(() => prepare('(value)').evaluate(coreVat.globalEnvironment))
      .toThrow('Unbound variable: `value`.');
  });

  test('reports a runtime error inside parentheses once, naming where', () => {
    expect(() => evaluate('(value[@x])[0]', '[1]'))
      .toThrow('`value[@x]`: Index must be an `Int`; got a value of class `Symbol`.');
    expect(() => evaluate('(value)[@x]', '[1]'))
      .toThrow('`(value)[@x]`: Index must be an `Int`; got a value of class `Symbol`.');
    expect(() => evaluate('("x".displayWidth)[0]', '[1]'))
      .toThrow('`("x".displayWidth)[0]`: Cannot index a value of class `Int`.');
  });

  test('`value` is a variable like any other', () => {
    expect(variableName(FlanParser.parseExpression('value'))).toBe('value');
    expect(variableName(FlanParser.parseExpression('value.class'))).toBe('value');
  });

  test('applies a getter call directly after a number literal to the number', () => {
    expect(evaluate('1.class.name', 'null').string).toBe('Int');
    expect(evaluate('1.5.class.name', 'null').string).toBe('Float');
    expect(evaluate('[1, 2, 3][0..1].length', 'null').value).toBe(2n);
  });

  test('evaluates from the literal, ignoring the given value', () => {
    expect(evaluate('[10, 20][1]', '[1, 2]').value).toBe(20n);
    expect(evaluate('{ a: 1 }["a"]', '"x"').value).toBe(1n);
    expect(/** @type {Literal} */ (FlanParser.parseExpression('"abc"')).value
      .equals(Fval1Parser.parseOne('"abc"')))
      .toBe(true);
  });

  test('may be evaluated in the empty environment; the environment is checked', () => {
    expect(prepare('[1].length').evaluate(coreVat.globalEnvironment).value).toBe(1n);
    // @ts-expect-error: `null` for an `Environment`, on purpose
    expect(() => prepare('[1]').evaluate(null))
      .toThrow(FlanArgError);
    // @ts-expect-error: a value for an `Environment`, on purpose
    expect(() => prepare('[1]').evaluate(Fval1Parser.parseOne('1')))
      .toThrow(FlanArgError);
    expect(() => prepare('value').evaluate(coreVat.globalEnvironment))
      .toThrow(FlanRuntimeError);
  });

  test('reports a runtime error in a bracket form on a literal as usual', () => {
    expect(() => evaluate('[1][@x]', '1'))
      .toThrow('`[1][@x]`:');
    expect(() => evaluate('1[0]', '1'))
      .toThrow('`1[0]`: Cannot index a value of class `Int`.');
  });

  test('lists mix literals and variables', () => {
    const list = expressionsOf('"a;b".length; value');

    expect(list.length).toBe(2);
    expect(rootOf(list[0]).kind).toBe('literal');
    expect(variableName(list[1])).toBe('value');
  });
});

describe('record keys in the tag syntax', () => {
  test('are read in a literal, a computed value, and a parenthesized payload', () => {
    const compactOf = (expr) =>
      Fval1Stringifier.stringify(evaluate(expr, '{ k: "p.q@1" }'),
        Fval1Stringifier.COMPACT);

    expect(compactOf('{ a.b@1: 1, Tag@1: 2 }')).toBe('{Tag@1:2,a.b@1:1}');
    expect(compactOf('{ (value["k"]): 1, a.b@1: (value["k"]) }'))
      .toBe('{a.b@1:"p.q@1",p.q@1:1}');
    expect(compactOf('{ ("a.b"): 1, x.y@2: 2 }')).toBe('{"a.b":1,x.y@2:2}');
    expect(compactOf('#T@1({ a.b@1: (value.size) })')).toBe('#T@1{a.b@1:1}');
    expect(compactOf('{ a.b@1: 1 }["a.b@1"]')).toBe('1');
    expect(compactOf('{ a.b@1: { c@2: 3 } }["a.b@1"]["c@2"]')).toBe('3');
  });

  test('leave what follows a record applied to it', () => {
    expect(Fval1Stringifier.stringify(evaluate('{ a.b@1: 1, c: 2 }.size', '1')))
      .toBe('2');
  });

  test('are syntax errors in the generic ways when not in the tag syntax', () => {
    expect(() => FlanParser.parseExpression('{ a.b: 1 }'))
      .toThrow('1:3: Invalid record key: `a.b`.');
    expect(() => FlanParser.parseExpression('{ (value): 1, a .b@1: 1 }'))
      .toThrow('1:17: Unexpected token `.`; expected `:`.');
    expect(() => FlanParser.parseExpression('{ z: 0, @sym: 1 }'))
      .toThrow('1:9: Unexpected token `@sym`; expected a record key.');
  });
});

describe('variables', () => {
  test.each([
    ['value'], ['x'], ['value1'], ['v'], ['Value'], ['a1b2'], ['foo'],
    ['a_b'], ['_'], ['__'], ['_x'], ['_1'], ['x_'], ['a__b'], ['_true'],
    ['true_'], ['__proto__']
  ])('parses %s as a variable', (name) => {
    const expression = FlanParser.parseExpression(`${name}.class.name`);

    expect(variableName(expression)).toBe(name);
    expect(FreeVariables.of(expression)).toStrictEqual([name]);
    expect(coreVat.prepareExpression(expression).evaluate(coreVat.globalEnvironment.with(name, Fval1Parser.parseOne('[1]')))
      .string).toBe('Array');
  });

  test.each([
    ['true', 'Boolean'], ['false', 'Boolean'], ['null', 'Null'],
    ['undefined', 'Undefined'], ['infinity', 'Float'], ['nan', 'Float']
  ])('keeps the reserved word %s a literal', (word, className) => {
    const expression = FlanParser.parseExpression(`${word}.class.name`);

    expect(rootOf(expression).kind).toBe('literal');
    expect(FreeVariables.of(expression)).toStrictEqual([]);
    expect(coreVat.prepareExpression(expression)
      .evaluate(coreVat.globalEnvironment).string).toBe(className);
  });

  test('`void` is reserved: an expression which produces `void`, not a variable', () => {
    const expression = FlanParser.parseExpression('void');

    expect(rootOf(expression).kind).toBe('block');
    expect(FreeVariables.of(expression)).toStrictEqual([]);
    expect(coreVat.prepareExpression(expression)
      .evaluateElseNull(coreVat.globalEnvironment)).toBeNull();
    expect(() => coreVat.prepareExpression(
      FlanParser.parseExpression('[][0].class')).evaluate(coreVat.globalEnvironment))
      .toThrow(FlanRuntimeError);
  });

  test('a word which is not an identifier is a syntax error', () => {
    expect(() => FlanParser.parseExpression('a@b')).toThrow('Not an identifier: `a@b`.');
    expect(() => FlanParser.parseExpression('Tag@1')).toThrow('Not an identifier: `Tag@1`.');
  });

  test.each`
    text            | message
    ${'a@.class'}   | ${'1:1: Not an identifier: `a@`.'}
    ${'x@0'}        | ${'1:1: Not an identifier: `x@0`.'}
    ${'(_1@b)'}     | ${'1:2: Not an identifier: `_1@b`.'}
    ${'value; a@1'} | ${'1:8: Not an identifier: `a@1`.'}
  `('a word almost an identifier is a syntax error where it is written: $text', ({ text, message }) => {
    expect(() => expressionsOf(text)).toThrow(message);
  });

  test('a variable name is an identifier of up to 100 characters', () => {
    const name        = 'v'.repeat(100);
    const value       = Fval1Parser.parseOne('[1]');
    const environment = coreVat.globalEnvironment.with(name, value);

    expect(prepare(name).evaluate(environment)).toBe(value);
    expect(FreeVariables.of(FlanParser.parseExpression(`${name}.class`))).toStrictEqual([name]);
    expect(() => FlanParser.parseExpression(`${name}v.class`))
      .toThrow(`1:1: Not an identifier: \`${name}v\`.`);
    expect(() => FlanParser.parseExpression(`(${name}v)`))
      .toThrow(`1:2: Not an identifier: \`${name}v\`.`);
  });

  test('lists free variables once each, in order of first appearance', () => {
    const list = expressionsOf('b; (a)[0]; b.class; [1]; ((c))');
    const names = list.flatMap((e) => FreeVariables.of(e));

    expect(names).toStrictEqual(['b', 'a', 'b', 'c']);
    expect(Object.isFrozen(FreeVariables.of(list[0]))).toBe(true);
  });

  test('evaluates against an environment with several bindings', () => {
    const environment = coreVat.globalEnvironment
      .with('a', Fval1Parser.parseOne('[10, 20]'))
      .with('b', Fval1Parser.parseOne('{ x: "y" }'));

    expect(prepare('a[1]').evaluate(environment).value).toBe(20n);
    expect(prepare('b["x"]').evaluate(environment).value).toBe('y');
    expect(prepare('(a).length').evaluate(environment).value).toBe(2n);
  });

  test.each`
    text                               | name
    ${'#ident("x")'}                  | ${'x'}
    ${'#ident("op ==")'}              | ${'op =='}
    ${'#ident("")'}                   | ${''}
    ${'#ident("const")'}              | ${'const'}
    ${'#ident("void")'}               | ${'void'}
    ${'#ident("a\\u{62}c")'}          | ${'abc'}
    ${'#ident ( "x" )'}               | ${'x'}
    ${'#ident(/* c */ "x" // d\n)'}   | ${'x'}
    ${'#ident("""\nx\n-""")'}         | ${'x'}
    ${'#ident("""\nx\n""")'}          | ${'x\n'}
  `('`#ident` names a variable by a string literal: $text', ({ text, name }) => {
    const value       = Fval1Parser.parseOne('[1, 2]');
    const expression  = FlanParser.parseExpression(text);
    const environment = coreVat.globalEnvironment.with(name, value);

    expect(variableName(expression)).toBe(name);
    expect(FreeVariables.of(expression)).toStrictEqual([name]);
    expect(coreVat.prepareExpression(expression).evaluate(environment))
      .toBe(value);
  });

  test('a `#ident` reference is the variable, with anything applied to it', () => {
    const iota        = new FabricIota(7n);
    const environment = new Vat(ImportSources.CORE).globalEnvironment
      .with('a b', Fval1Parser.parseOne('[10, 20]'))
      .with('f', new FabricFunction(iota, 1, ([x]) => x));
    const is = (text, want) => {
      const got = prepare(text).evaluate(environment);

      expect(got.equals(Fval1Parser.parseOne(want))).toBe(true);
    };

    is('#ident("a b")[1]', '20');
    is('#ident("a b").length', '2');
    is('#ident("a b")."get length"()', '2');
    is('#ident("f")(3)', '3');
    is('(#ident("a b"))[0]', '10');
    is('[#ident("a b")[0], #ident("f")(4)]', '[10, 4]');
    is('{ k: #ident("a b") }["k"].length', '2');
    is('[hole * #ident("a b").length].length', '2');
    is('#"T"(#ident("a b")).payload.length', '2');
    is('#"T"[#ident("f")(1)].payload.length', '1');
    is('[...#ident("a b")].length', '2');
    is('#ident("f")(#ident("a b"))[1]', '20');
    is('#ident("f")(1) ?? #ident("unbound")', '1');
    expect(FreeVariables.of(FlanParser.parseExpression('[#ident("p"), q, #ident("p"), #ident("r s")]'))).toStrictEqual(['p', 'q', 'r s']);
  });

  test('a `#ident` reference is unbound as the variable is, shown as written', () => {
    const run = (text) =>
      prepare(text).evaluate(coreVat.globalEnvironment);

    expect(() => run('#ident("b")')).toThrow('Unbound variable: `b`.');
    expect(() => run('#ident("b").class')).toThrow('Unbound variable: `b`.');
    expect(() => run('#ident("op ==")(1, 2)'))
      .toThrow('Unbound variable: `"op =="`.');
    expect(() => run('[#ident("const")]'))
      .toThrow('Unbound variable: `"const"`.');
  });

  test.each`
    text                   | message
    ${'#ident'}            | ${'1:7: Expected `(`.'}
    ${'#ident x'}          | ${'1:8: Unexpected token `x`; expected `(`.'}
    ${'#ident["x"]'}       | ${'1:7: Unexpected token `[`; expected `(`.'}
    ${'#ident()'}          | ${'1:8: Unexpected token `)`; expected a string.'}
    ${'#ident(x)'}         | ${'1:8: Unexpected token `x`; expected a string.'}
    ${'#ident(1)'}         | ${'1:8: Unexpected token `1`; expected a string.'}
    ${'#ident(@"x")'}      | ${'1:8: Unexpected token `@"x"`; expected a string.'}
    ${'#ident(("x"))'}     | ${'1:8: Unexpected token `(`; expected a string.'}
    ${'#ident("x" "y")'}   | ${'1:12: Unexpected token `"y"`; expected `)`.'}
    ${'#ident("x", "y")'}  | ${'1:11: Unexpected token `,`; expected `)`.'}
    ${'#ident("x".class)'} | ${'1:11: Unexpected token `.`; expected `)`.'}
    ${'#ident("x"'}        | ${'1:11: Expected `)`.'}
    ${'[#ident(1)]'}       | ${'1:9: Unexpected token `1`; expected a string.'}
    ${'# ident("x")'}      | ${'1:2: Expected a tag.'}
    ${'#idents("x")'}      | ${'1:2: The pickle tag `idents` must be quoted: write `#"idents"`.'}
    ${'#Ident("x")'}       | ${'1:2: The pickle tag `Ident` must be quoted: write `#"Ident"`.'}
  `('a malformed `#ident` is a syntax error: $text', ({ text, message }) => {
    expect(() => FlanParser.parseExpression(text)).toThrow(FlanSyntaxError);
    expect(() => FlanParser.parseExpression(text)).toThrow(message);
  });

  test('`#ident` with more of a tag after it is a pickle', () => {
    const value = prepare('#ident@1("x")').evaluate(coreVat.globalEnvironment);

    expect(value.typeName).toBe('pickle');
    expect(prepare('#ident.x@1("x")').evaluate(coreVat.globalEnvironment)
      .typeName).toBe('pickle');
  });

  test('an unbound variable is a runtime error, with no context', () => {
    const environment = coreVat.globalEnvironment.with('a', Fval1Parser.parseOne('1'));

    expect(() => prepare('b').evaluate(environment))
      .toThrow('Unbound variable: `b`.');
    expect(() => prepare('b.class').evaluate(environment))
      .toThrow('Unbound variable: `b`.');
    expect(() => prepare('(b).class').evaluate(environment))
      .toThrow('Unbound variable: `b`.');
  });
});

describe('evaluate()', () => {
  test('applies bracket forms left to right', () => {
    expect(evaluate('value[1]["x"][2]', '[null, { x: [0, 10, 20] }]').value).toBe(20n);
  });

  test('yields ordinary values from getter calls', () => {
    expect(evaluate('value.tag.class.name', '#Abc@1(1)').string).toBe('Symbol');
    expect(evaluate('value.tag.string', '#Abc@1(1)').value).toBe('Abc@1');
    expect(evaluate('value.blob.length', '#base64 [x: AAEC]').value).toBe(3n);
    expect(evaluate('value.string', '@florp').value).toBe('florp');
    expect(evaluate('value.class.name', '1').string).toBe('Int');
    expect(evaluate('value.class.name.string', '1').value).toBe('Int');
    expect(evaluate('value.class.name.class.name', '1').string).toBe('Symbol');
  });

  test('indexes strings by code point', () => {
    expect(evaluate('value[1]', '"a\u{1f600}b"').value).toBe(0x1f600);
    expect(evaluate('value.length', '"a\u{1f600}b"').value).toBe(3n);
    expect(evaluate('value.displayWidth', '"a\u{1f600}b"').value).toBe(4n);
    expect(evaluate('value.displayWidth', '"\u{6f22}\u{5b57} e\u{301}"').value)
      .toBe(6n);
  });

  test('names what failed in the error, with its inner whitespace', () => {
    expect(() => evaluate('value[0].florp', '[1]'))
      .toThrow(/`value\[0\]\.florp`: /);
    expect(() => evaluate('value [ @x ]', '[1]'))
      .toThrow('`value [ @x ]`: Index must be an `Int`; got a value of class `Symbol`.');
  });

  test('throws an argument error for a non-value', () => {
    // @ts-expect-error: a bigint for an `Environment`, on purpose
    expect(() => prepare('value').evaluate(1n)).toThrow(FlanArgError);
  });

  test.each([
    ['value[1]', '{ 1: "one" }'],
    ['value["1"]', '[0, 1]'],
    ['value[0]', '[hole]'],
    ['value[2]', '[0, 1]'],
    ['value[-1]', '[0, 1]'],
    ['value.length', '{}'],
    ['value.size', '1'],
    ['value.florp', '[]'],
    ['value["a"]', '{ b: 1 }']
  ])('reports a runtime error for %s on %s', (expr, text) => {
    expect(() => evaluate(expr, text)).toThrow(FlanRuntimeError);
  });
});

describe('method calls', () => {
  test('parse with any value as an argument, and whitespace', () => {
    expect(chainLength(FlanParser.parseExpression('value.hash(@fid1)'))).toBe(1);
    expect(chainLength(FlanParser.parseExpression('value . hash ( @fid1 )'))).toBe(1);
    expect(chainLength(FlanParser.parseExpression('value.f()'))).toBe(1);
    expect(chainLength(FlanParser.parseExpression('value.f(1, "a", [1, { b: 2 }], @s)')))
      .toBe(1);
    expect(chainLength(FlanParser.parseExpression('value.f(#T@1(1)).g["x"].h(1)')))
      .toBe(4);
  });

  test.each`
    text                  | message
    ${'value.f('}         | ${'1:9: Expected an expression.'}
    ${'value.f(1'}        | ${'1:10: Expected `,` or `)`.'}
    ${'value.f(1,'}       | ${'1:11: Expected an expression.'}
    ${'value.f(1,)'}      | ${'1:10: Trailing comma not allowed.'}
    ${'value.f(,)'}       | ${'1:9: Unexpected token `,`; expected an expression.'}
    ${'value.f(1 2)'}     | ${'1:11: Unexpected token `2`; expected `,` or `)`.'}
    ${'value.f(a b)'}     | ${'1:11: Unexpected token `b`; expected `,` or `)`.'}
    ${'value.f(a;)'}      | ${'1:10: Unexpected token `;`; expected `,` or `)`.'}
    ${'value.f(a]'}       | ${'1:10: Unexpected token `]`; expected `,` or `)`.'}
    ${'value.f(1)x'}      | ${'1:11: Unexpected token `x` after the expression.'}
    ${'value.f(...)'}     | ${'1:12: Unexpected token `)`; expected an expression.'}
    ${'value.f(... ...a)'} | ${'1:13: Unexpected token `...`; expected an expression.'}
    ${'value.f(...a b)'}  | ${'1:14: Unexpected token `b`; expected `,` or `)`.'}
    ${'value.f(...a'}     | ${'1:13: Expected `,` or `)`.'}
    ${'value[...a]'}      | ${'1:7: Cannot use a spread in a bracket form; write it in a method call, `."op []"(...)`.'}
    ${'value[ ... a]'}    | ${'1:8: Cannot use a spread in a bracket form; write it in a method call, `."op []"(...)`.'}
    ${'value.f(a.)'}      | ${'1:11: Unexpected token `)`; expected an identifier or a string.'}
    ${'value.f([1,)'}     | ${'1:12: Unexpected token `)`; expected a value.'}
    ${'value.f(1)x'}      | ${'1:11: Unexpected token `x` after the expression.'}
  `('reports $message for $text', ({ text, message }) => {
    expect(() => FlanParser.parseExpression(text)).toThrow(FlanSyntaxError);
    expect(() => FlanParser.parseExpression(text)).toThrow(message);
  });

  test('hashes with the named algorithm after checking the argument', () => {
    const hash = evaluate('value.hash(@fid1)', '[1]');

    expect(hash.typeName).toBe('hash');
    expect(hash.tag.typeName).toBe('symbol');
    expect(hash.tag.string).toBe('fid1');
    expect(hash.equals(Fid1.hash(Fval1Parser.parseOne('[1]')))).toBe(true);
    expect(evaluate('value.hash(@fid1).tag', '[1]').string).toBe('fid1');
    expect(evaluate('value.hash(@"fid1")', '[1]').equals(hash)).toBe(true);
    expect(() => evaluate('value.hash(@md5)', '1'))
      .toThrow('`value.hash(@md5)`: Unknown hash algorithm: `md5`.');
    expect(() => evaluate('value.hash(1)', '"x"'))
      .toThrow('Argument 1 of `.hash()` must be a `Symbol`; got a value of class `Int`.');
    expect(() => evaluate('value.hash("fid1")', '"x"'))
      .toThrow('`value.hash("fid1")`: Argument 1 of `.hash()` must be a `Symbol`; got a value of class `String`.');
  });

  test('a name after `.` may be a string, standing for any name', () => {
    expect(evaluate('value."length"', '[1, 2]').value).toBe(2n);
    expect(evaluate('value."op []"(1)', '[1, 2]').value).toBe(2n);
    expect(evaluate('value."op []"("a")', '{ a: 3 }').value).toBe(3n);
    expect(evaluate('value."hash"(@fid1).tag', '[1]').string).toBe('fid1');
    expect(evaluate('value."hash"(@fid1).class.name', '[1]').string).toBe('Hash');
    expect(() => evaluate('value."constructor"', '[1]'))
      .toThrow('`value."constructor"`: Cannot get `.constructor` of a value of class `Array`.');
    expect(() => evaluate('value."op []"', '[1]'))
      .toThrow('`value."op []"`: Cannot get `."op []"` of a value of class `Array`.');
    expect(() => evaluate('value."no such"', '[1]'))
      .toThrow('`value."no such"`: Cannot get `."no such"` of a value of class `Array`.');
    // The spelled-out bracket form is the bracket form, and reports as it
    // does.
    expect(() => evaluate('value."op []"(1)', '1'))
      .toThrow('`value."op []"(1)`: Cannot index a value of class `Int`.');
    expect(() => evaluate('value."op []"(1, 2)', '[1]'))
      .toThrow('`value."op []"(1, 2)`: Method `."op []"()` takes 1 argument; got 2.');
    expect(() => evaluate('value[1]', '1'))
      .toThrow('`value[1]`: Cannot index a value of class `Int`.');
    expect(() => FlanParser.parseExpression('value.('))
      .toThrow('Unexpected token `(`; expected an identifier or a string.');
    expect(() => FlanParser.parseExpression('value."x'))
      .toThrow(FlanSyntaxError);
  });

  test('a getter call is a call of the method `get <name>`', () => {
    expect(evaluate('value."get length"()', '[1, 2]').value).toBe(2n);
    expect(evaluate('value."get class"()', '[1, 2]').classNameString)
      .toBe('Array');
    expect(evaluate('value."get length"()."get class"()', '"x"').classNameString)
      .toBe('Int');
    expect(() => evaluate('value."get length"', '[1]'))
      .toThrow('`value."get length"`: Cannot get `."get length"` of a value of class `Array`.');
    expect(() => evaluate('value."get length"(1)', '[1]'))
      .toThrow('`value."get length"(1)`: Method `."get length"()` takes 0 arguments; got 1.');
    // The spelled-out getter is the getter itself, and reports as it does.
    expect(() => evaluate('value."get bogus"()', '[1]'))
      .toThrow('`value."get bogus"()`: Cannot get `.bogus` of a value of class `Array`.');
  });

  test('a method and a `get` method of the same name are different methods', () => {
    expect(() => evaluate('value.hash', '[1]'))
      .toThrow('`value.hash`: Cannot get `.hash` of a value of class `Array`.');
    // The spelled-out getter is the getter itself.
    expect(() => evaluate('value."get hash"()', '[1]'))
      .toThrow('`value."get hash"()`: Cannot get `.hash` of a value of class `Array`.');
    expect(() => evaluate('value.length()', '[1]'))
      .toThrow('`value.length()`: Cannot call `.length()` on a value of class `Array`.');
  });

  test('a getter and a method of the same name are both reached, each by its form', () => {
    /** A value whose type has a getter `get twice` and a method `twice`. */
    class Both extends FabricIota {
      // @defaultConstructor

      ['_model_get twice']() {
        return new FabricArray([this, this]);
      }

      _model_twice(value) {
        return new FabricArray([value, value]);
      }
    }

    const both     = new Both(7n);
    const bindings = coreVat.globalEnvironment.with('value', both);
    const run      = (text) =>
      prepare(text).evaluate(bindings);

    expect(run('value.twice[0]')).toBe(both);
    expect(run('value."get twice"()[1]')).toBe(both);
    expect(run('value.twice(value.sequence)[1].class.name').string).toBe('Int');
    expect(() => run('value.twice()'))
      .toThrow('`value.twice()`: Method `.twice()` takes 1 argument; got 0.');
  });

  test('a name after `.` is an identifier of up to 100 characters', () => {
    const name = 'n'.repeat(100);

    expect(() => evaluate(`value.${name}`, '[1]'))
      .toThrow(`\`value.${name}\`: Cannot get \`.${name}\` of a value of class \`Array\`.`);
    expect(() => evaluate(`value.${name}()`, '[1]'))
      .toThrow(`\`value.${name}()\`: Cannot call \`.${name}()\` on a value of class \`Array\`.`);
    expect(() => FlanParser.parseExpression(`value.${name}n`))
      .toThrow(`1:7: Not an identifier: \`${name}n\`.`);
    expect(() => FlanParser.parseExpression(`value.${name}n()`))
      .toThrow(`1:7: Not an identifier: \`${name}n\`.`);
  });

  test('a variable name of up to 100 characters may have `_` in it', () => {
    const name  = `_${'_'.repeat(98)}x`;
    const value = Fval1Parser.parseOne('[1]');
    const bound = coreVat.globalEnvironment.with(name, value);

    expect(name.length).toBe(100);
    expect(Fval1Stringifier.stringify(prepare(`${name}.class.name`).evaluate(bound),
      Fval1Stringifier.COMPACT))
      .toBe('@Array');
    expect(() => FlanParser.parseExpression(`_${name}`))
      .toThrow(`1:1: Not an identifier: \`_${name}\`.`);
    expect(() => FlanParser.parseExpression(`value._${name}`))
      .toThrow(`1:7: Not an identifier: \`_${name}\`.`);
  });

  test.each`
    text                | message
    ${'value.a@b'}      | ${'1:7: Not an identifier: `a@b`.'}
    ${'value.Tag@1'}    | ${'1:7: Not an identifier: `Tag@1`.'}
    ${'value.x@0()'}    | ${'1:7: Not an identifier: `x@0`.'}
    ${'value.class.a1@'} | ${'1:13: Not an identifier: `a1@`.'}
  `('a word almost an identifier after `.` is a syntax error: $text', ({ text, message }) => {
    expect(() => FlanParser.parseExpression(text)).toThrow(message);
  });

  test.each`
    text              | message
    ${'value.a_b'}    | ${'`value.a_b`: Cannot get `.a_b` of a value of class `Array`.'}
    ${'value._'}      | ${'`value._`: Cannot get `._` of a value of class `Array`.'}
    ${'value._x()'}   | ${'`value._x()`: Cannot call `._x()` on a value of class `Array`.'}
    ${'value.__proto__'} | ${'`value.__proto__`: Cannot get `.__proto__` of a value of class `Array`.'}
  `('a name with `_` in it, in a getter call or a method call, is a name like any other: $text', ({ text, message }) => {
    expect(() => evaluate(text, '[1]')).toThrow(message);
  });

  test('resolves a method on the value, then checks the arity', () => {
    expect(() => evaluate('value.length()', '[1]'))
      .toThrow('`value.length()`: Cannot call `.length()` on a value of class `Array`.');
    expect(() => evaluate('value.hash', '[1]'))
      .toThrow('`value.hash`: Cannot get `.hash` of a value of class `Array`.');
    expect(() => evaluate('value.bogus()', '1'))
      .toThrow('`value.bogus()`: Cannot call `.bogus()` on a value of class `Int`.');
    expect(() => evaluate('value.hash()', '[1]'))
      .toThrow('Method `.hash()` takes 1 argument; got 0.');
    expect(() => evaluate('value.hash(@a, @b, @c)', '[1]'))
      .toThrow('Method `.hash()` takes 1 argument; got 3.');
    expect(() => evaluate('value.hash(@a)', '[1]'))
      .toThrow(FlanRuntimeError);
  });

  test('an error about the call, or an argument of it, has the whole call as written', () => {
    expect(() => evaluate('value . hash ( @md5 )', 'null'))
      .toThrow('`value . hash ( @md5 )`: Unknown hash algorithm: `md5`.');
    expect(() => evaluate('value . hash ( 1 )', 'null'))
      .toThrow('`value . hash ( 1 )`: Argument 1 of `.hash()` must be a `Symbol`; got a value of class `Int`.');
    expect(() => evaluate('value . hash ( [1][0] )', 'null'))
      .toThrow('`value . hash ( [1][0] )`: Argument 1 of `.hash()` must be a `Symbol`; got a value of class `Int`.');
  });
});

describe('calls', () => {
  /** @type {Array<string>} What the functions below were called with. */
  let calls;

  /**
   * Makes an environment which binds `value` to `[1, 2, 3]`, `pair` to a
   * function of two arguments which returns an array of them, `note` to a
   * function of one argument which records it in {@link calls} and returns
   * it, and `self` to a function of no arguments which returns `pair`.
   *
   * @returns {Environment} The environment.
   */
  const callEnv = () => {
    const pair = new FabricFunction(new FabricIota(-1n, 'pair'), 2,
      ([a, b]) => new FabricArray([a, b]));
    const note = new FabricFunction(new FabricIota(-2n, 'note'), 1, ([a]) => {
      calls.push(Fval1Stringifier.stringify(a, Fval1Stringifier.COMPACT));
      return a;
    });
    const self = new FabricFunction(new FabricIota(-3n, 'self'), 0, () => pair);

    return coreVat.globalEnvironment
      .with('value', Fval1Parser.parseOne('[1, 2, 3]'))
      .with('pair', pair)
      .with('note', note)
      .with('self', self);
  };

  /**
   * Evaluates an expression in {@link callEnv}'s environment and writes the
   * result as compact FVAL1.
   *
   * @param {string} text The expression.
   * @returns {string} The result.
   */
  const run = (text) => Fval1Stringifier.stringify(
    prepare(text).evaluate(callEnv()),
    Fval1Stringifier.COMPACT);

  beforeEach(() => {
    calls = [];
  });

  test.each`
    text                            | count
    ${'f()'}                        | ${1}
    ${'f ( )'}                      | ${1}
    ${'f(1)'}                       | ${1}
    ${'f(1, "a", [1, { b: 2 }])'}   | ${1}
    ${'f(1)(2)'}                    | ${2}
    ${'f(1).g(2)[3](4)'}            | ${4}
    ${'(f)(1)'}                     | ${1}
    ${'[1](2)'}                     | ${1}
    ${'#T@1(1)(2)'}                 | ${1}
    ${'f\n(1)'}                     | ${1}
    ${'f(...a, 1, ...b)'}           | ${1}
  `('parses $text with $count form(s) applied', ({ text, count }) => {
    expect(chainLength(FlanParser.parseExpression(text))).toBe(count);
  });

  test.each`
    text              | message
    ${'f('}           | ${'1:3: Expected an expression.'}
    ${'f(1'}          | ${'1:4: Expected `,` or `)`.'}
    ${'f(1,)'}        | ${'1:4: Trailing comma not allowed.'}
    ${'f(,)'}         | ${'1:3: Unexpected token `,`; expected an expression.'}
    ${'f(1 2)'}       | ${'1:5: Unexpected token `2`; expected `,` or `)`.'}
    ${'f(;)'}         | ${'1:3: Unexpected token `;`; expected an expression.'}
    ${'f(...)'}       | ${'1:6: Unexpected token `)`; expected an expression.'}
    ${'f(1]'}         | ${'1:4: Unexpected token `]`; expected `,` or `)`.'}
    ${'f()x'}         | ${'1:4: Unexpected token `x` after the expression.'}
  `('reports $message for $text', ({ text, message }) => {
    expect(() => FlanParser.parseExpression(text)).toThrow(FlanSyntaxError);
    expect(() => FlanParser.parseExpression(text)).toThrow(message);
  });

  test('in a list of statements, a `(` on a new line begins an expression', () => {
    expect(expressionsOf('f\n(1)').map((e) => chainLength(e)))
      .toStrictEqual([0, 0]);
    expect(expressionsOf('f (1)').map((e) => chainLength(e)))
      .toStrictEqual([1]);
    expect(expressionsOf('f(\n1\n)\n(2)').map((e) => chainLength(e)))
      .toStrictEqual([1, 0]);
  });

  test('names the variables in the arguments as free', () => {
    expect(FreeVariables.of(FlanParser.parseExpression('f(a, [b], ...c)(a)')))
      .toStrictEqual(['f', 'a', 'b', 'c']);
  });

  test.each`
    text                              | result
    ${'pair(1, 2)'}                   | ${'[1,2]'}
    ${'pair( value[0] , value )'}     | ${'[1,[1,2,3]]'}
    ${'(pair)(1, 2)'}                 | ${'[1,2]'}
    ${'pair."op ()"(1, 2)'}           | ${'[1,2]'}
    ${'pair(1, 2)[1]'}                | ${'2'}
    ${'pair(1, 2).length'}            | ${'2'}
    ${'self()(1, 2)'}                 | ${'[1,2]'}
    ${'pair(...[1, 2])'}              | ${'[1,2]'}
    ${'pair(1, ...[2])'}              | ${'[1,2]'}
    ${'pair(...[], 1, ...[], 2)'}     | ${'[1,2]'}
    ${'pair(pair(1, 2), note(3))'}    | ${'[[1,2],3]'}
    ${'[pair(1, 2), note(4)]'}        | ${'[[1,2],4]'}
    ${'{ a: pair(1, 2) }'}            | ${'{a:[1,2]}'}
    ${'note(1).class.name'}           | ${'@Int'}
  `('evaluates $text to $result', ({ text, result }) => {
    expect(run(text)).toBe(result);
  });

  test('evaluates the arguments left to right, each once, before the call', () => {
    expect(run('pair(note(1), pair(note(2), note(3)))')).toBe('[1,[2,3]]');
    expect(calls).toStrictEqual(['1', '2', '3']);
  });

  test('evaluates the arguments before checking what is called', () => {
    expect(() => run('value(note(1))'))
      .toThrow('`value(note(1))`: Cannot call a value of class `Array`.');
    expect(() => run('pair(note(2))'))
      .toThrow('`pair(note(2))`: Function `pair` takes 2 arguments; got 1.');
    expect(calls).toStrictEqual(['1', '2']);
  });

  test.each`
    text                    | message
    ${'value()'}            | ${'`value()`: Cannot call a value of class `Array`.'}
    ${'value[0](1)'}        | ${'`value[0](1)`: Cannot call a value of class `Int`.'}
    ${'pair(1, 2)(3)'}      | ${'`pair(1, 2)(3)`: Cannot call a value of class `Array`.'}
    ${'#T@1(1)(2)'}         | ${'`#T@1(1)(2)`: Cannot call a value of class `Pickle`.'}
    ${'value."op ()"()'}    | ${'`value."op ()"()`: Cannot call a value of class `Array`.'}
    ${'pair()'}             | ${'`pair()`: Function `pair` takes 2 arguments; got 0.'}
    ${'pair(1)'}            | ${'`pair(1)`: Function `pair` takes 2 arguments; got 1.'}
    ${'pair( 1, 2, 3 )'}    | ${'`pair( 1, 2, 3 )`: Function `pair` takes 2 arguments; got 3.'}
    ${'pair(...value)'}     | ${'`pair(...value)`: Function `pair` takes 2 arguments; got 3.'}
    ${'pair."op ()"(1)'}    | ${'`pair."op ()"(1)`: Function `pair` takes 2 arguments; got 1.'}
    ${'self(1)'}            | ${'`self(1)`: Function `self` takes 0 arguments; got 1.'}
    ${'note()'}             | ${'`note()`: Function `note` takes 1 argument; got 0.'}
    ${'pair(value[@x], 1)'}  | ${'`value[@x]`: Index must be an `Int`; got a value of class `Symbol`.'}
    ${'pair(1, (value[@x]))'} | ${'`value[@x]`: Index must be an `Int`; got a value of class `Symbol`.'}
    ${'pair(q, 1)'}         | ${'`q`: Unbound variable: `q`.'}
    ${'pair([value[@x]], 1)'} | ${'`value[@x]`: Index must be an `Int`; got a value of class `Symbol`.'}
    ${'pair(...(0 + 1))'}   | ${'`0 + 1`: Cannot convert a value of class `Int` to class `Array`.'}
    ${'pair(...[1, hole, ...[]])'} | ${'`[1, hole, ...[]]`: Arguments must not have holes; index 1 is a hole.'}
    ${'pair(1, 2).pair'}    | ${'`pair(1, 2).pair`: Cannot get `.pair` of a value of class `Array`.'}
    ${'pair.length'}        | ${'`pair.length`: Cannot get `.length` of `pair`: it has no such getter.'}
    ${'pair[0]'}            | ${'`pair[0]`: Cannot index `pair`: it has no method `op []`.'}
  `('reports $message for $text', ({ text, message }) => {
    expect(() => run(text)).toThrow(FlanRuntimeError);
    expect(() => run(text)).toThrow(message);
  });
});

describe('arguments and keys', () => {
  /**
   * Makes an environment binding the given names to the values the given FVAL1
   * texts denote.
   *
   * @param {object} bindings Map from name to FVAL1 text.
   * @returns {Environment} The environment.
   */
  const envOf = (bindings) => {
    let environment = coreVat.globalEnvironment;

    for (const [name, text] of Object.entries(bindings)) {
      environment = environment.with(name, Fval1Parser.parseOne(text));
    }

    return environment;
  };

  /**
   * Evaluates an expression in an environment of the given bindings and
   * writes the result as compact FVAL1.
   *
   * @param {string} text The expression.
   * @param {object} bindings Map from name to FVAL1 text.
   * @returns {string} The result.
   */
  const run = (text, bindings) =>
    Fval1Stringifier.stringify(
      prepare(text).evaluate(envOf(bindings)),
      Fval1Stringifier.COMPACT);

  const bindings = {
    arr: '[10, 20, 30]',
    i:   '1',
    k:   '"a"',
    r:   '{ a: [7, 8], k: "no" }',
    s:   '@fid1'
  };

  test.each`
    text                              | result
    ${'arr[i]'}                       | ${'20'}
    ${'arr[r["a"].size]'}             | ${'30'}
    ${'r[k]'}                         | ${'[7,8]'}
    ${'r[k][i]'}                      | ${'8'}
    ${'r[k][0]'}                      | ${'7'}
    ${'arr[[0, 2][1]]'}               | ${'30'}
    ${'[1, 0][[1, 0][i]]'}            | ${'1'}
    ${'arr[(i)]'}                     | ${'20'}
    ${'r[(k)]'}                       | ${'[7,8]'}
    ${'r[((k))]'}                     | ${'[7,8]'}
    ${'arr."op []"(i)'}               | ${'20'}
    ${'arr."op []"(r["a"].size)'}     | ${'30'}
    ${'r."op []"(k)'}                 | ${'[7,8]'}
    ${'r."op []"((k))'}               | ${'[7,8]'}
    ${'arr."op []"([1, 0][i])'}       | ${'10'}
    ${'arr."op []"([i][0])'}          | ${'20'}
    ${'[0, 1, 2, 3]."op []"(arr."op []"(0) .class.name.string.length)'} | ${'3'}
    ${'[0, 1, 2, 3][arr[0] .class.name.string.length]'} | ${'3'}
    ${'r[@a]'}                        | ${'[7,8]'}
    ${'r[@k]'}                        | ${'"no"'}
    ${'r."op []"(@a)'}                | ${'[7,8]'}
    ${'{ Int: 5 }[i.class.name]'}     | ${'5'}
  `('$text evaluates to $result', ({ text, result }) => {
    expect(run(text, bindings)).toBe(result);
  });

  test('a `symbol` and a `string` of one name are the same record key', () => {
    expect(run('r[@a]', bindings)).toBe(run('r["a"]', bindings));
    expect(run('r[k.class.name] ?? @none', bindings)).toBe('@none');
  });

  test('a variable in brackets is a reference to a binding, not a literal key', () => {
    expect(run('r[k]', bindings)).toBe('[7,8]');
    expect(run('r["k"]', bindings)).toBe('"no"');
  });

  test('an argument is evaluated in the environment of the whole expression', () => {
    expect(() => run('arr[value]', bindings))
      .toThrow('`value`: Unbound variable: `value`.');
    expect(run('r[k]', { ...bindings, k: '"k"' })).toBe('"no"');
  });

  test('a method argument may be any expression', () => {
    const hash = run('arr.hash(@fid1)', bindings);

    expect(run('arr.hash(s)', bindings)).toBe(hash);
    expect(run('arr.hash((s))', bindings)).toBe(hash);
    expect(run('arr.hash([s][0])', bindings)).toBe(hash);
    expect(run('arr.hash({ x: s }["x"])', bindings)).toBe(hash);
    expect(run('arr.hash(arr.hash(s).tag)', bindings)).toBe(hash);
  });

  test('arguments nest, as parenthesized expressions do', () => {
    const depth = 100;
    const z     = { z: '[0]' };

    expect(run(`${'z['.repeat(depth)}0${']'.repeat(depth)}`, z)).toBe('0');
    expect(run(`${'z."op []"('.repeat(depth)}0${')'.repeat(depth)}`, z))
      .toBe('0');
    expect(run(`${'z[z."op []"('.repeat(depth)}0${')]'.repeat(depth)}`, z))
      .toBe('0');
  });

  test('the bracket form means what its method call means, errors included', () => {
    const pairs = [
      ['arr[i]', 'arr."op []"(i)'],
      ['r[k]', 'r."op []"(k)'],
      ['arr[[0, 2][i]]', 'arr."op []"([0, 2][i])']
    ];

    for (const [bracket, method] of pairs) {
      expect(run(bracket, bindings)).toBe(run(method, bindings));
    }

    expect(() => run('arr[k]', bindings))
      .toThrow('`arr[k]`: Index must be an `Int`; got a value of class `String`.');
    expect(() => run('arr."op []"(k)', bindings))
      .toThrow('`arr."op []"(k)`: Index must be an `Int`; got a value of class `String`.');
  });

  test.each`
    text            | message
    ${'arr[1.5]'}   | ${'`arr[1.5]`: Index must be an `Int`; got a value of class `Float`.'}
    ${'arr[null]'}  | ${'`arr[null]`: Index must be an `Int`; got a value of class `Null`.'}
    ${'arr[s]'}     | ${'`arr[s]`: Index must be an `Int`; got a value of class `Symbol`.'}
    ${'r[1]'}       | ${'`r[1]`: Record key must be a `Symbol` or a `String`; got a value of class `Int`.'}
    ${'r[i]'}       | ${'`r[i]`: Record key must be a `Symbol` or a `String`; got a value of class `Int`.'}
    ${'r[[k]]'}     | ${'`r[[k]]`: Record key must be a `Symbol` or a `String`; got a value of class `Array`.'}
    ${'r[null]'}    | ${'`r[null]`: Record key must be a `Symbol` or a `String`; got a value of class `Null`.'}
    ${'arr[i.class.name]'} | ${'`arr[i.class.name]`: Index must be an `Int`; got a value of class `Symbol`.'}
  `('a key of the wrong type is a runtime error, literal or computed: $text', ({ text, message }) => {
    expect(() => run(text, bindings)).toThrow(FlanRuntimeError);
    expect(() => run(text, bindings)).toThrow(message);
  });

  test.each`
    text                         | message
    ${'arr[arr[@x]]'}             | ${'`arr[@x]`: Index must be an `Int`; got a value of class `Symbol`.'}
    ${'arr.hash(arr[@x])'}   | ${'`arr[@x]`: Index must be an `Int`; got a value of class `Symbol`.'}
    ${'arr.hash(s, arr[@x])'} | ${'`arr[@x]`: Index must be an `Int`; got a value of class `Symbol`.'}
    ${'arr.hash((arr[@x]))'} | ${'`arr[@x]`: Index must be an `Int`; got a value of class `Symbol`.'}
    ${'arr.hash( arr /* c */ [@x] )'} | ${'`arr /* c */ [@x]`: Index must be an `Int`; got a value of class `Symbol`.'}
    ${'arr[q]'}                  | ${'`q`: Unbound variable: `q`.'}
    ${'arr.f(q)'}                | ${'`q`: Unbound variable: `q`.'}
    ${'arr[[arr[@x]]]'}           | ${'`arr[@x]`: Index must be an `Int`; got a value of class `Symbol`.'}
    ${'arr[[arr[@x]][0]]'}        | ${'`arr[@x]`: Index must be an `Int`; got a value of class `Symbol`.'}
    ${'arr[arr[arr[@x]]]'}        | ${'`arr[@x]`: Index must be an `Int`; got a value of class `Symbol`.'}
    ${'arr[1 .class.name]'}      | ${'`arr[1 .class.name]`: Index must be an `Int`; got a value of class `Symbol`.'}
  `('an error in an argument names the argument: $text', ({ text, message }) => {
    expect(() => run(text, bindings)).toThrow(message);
  });

  test.each`
    text                         | message
    ${'q.f(z)'}                  | ${'Unbound variable: `q`.'}
    ${'q[z]'}                    | ${'Unbound variable: `q`.'}
    ${'arr[@x].f(arr[@y])'}        | ${'`arr[@x]`: Index must be an `Int`; got a value of class `Symbol`.'}
    ${'arr.f(arr[@x], arr[@y])'}   | ${'`arr[@x]`: Index must be an `Int`; got a value of class `Symbol`.'}
    ${'arr.f(1, arr[@y])'}        | ${'`arr[@y]`: Index must be an `Int`; got a value of class `Symbol`.'}
    ${'arr.f(arr[@x])'}           | ${'`arr[@x]`: Index must be an `Int`; got a value of class `Symbol`.'}
    ${'arr.hash(s, arr[@x])'} | ${'`arr[@x]`: Index must be an `Int`; got a value of class `Symbol`.'}
    ${'(1)[arr[@x]]'}             | ${'`arr[@x]`: Index must be an `Int`; got a value of class `Symbol`.'}
    ${'arr.f(arr[0])'}           | ${'`arr.f(arr[0])`: Cannot call `.f()` on a value of class `Array`.'}
    ${'(1)[i]'}                  | ${'`(1)[i]`: Cannot index a value of class `Int`.'}
    ${'arr.hash(s, s)'}     | ${'`arr.hash(s, s)`: Method `.hash()` takes 1 argument; got 2.'}
  `('the receiver, then the arguments left to right, then the call: $text', ({ text, message }) => {
    expect(() => run(text, bindings)).toThrow(message);
  });

  describe('spreads among a method\'s arguments', () => {
    test.each`
      text                                     | result
      ${'arr."op []"(...[i])'}                 | ${'20'}
      ${'arr."op []"(...[], i, ...[])'}        | ${'20'}
      ${'arr."op []"(...[[2][0]])'}            | ${'30'}
      ${'arr."op []"(... /* c */ [r["a"].size])'} | ${'30'}
      ${'arr."op []"(...(r["a"]))'}            | ${null}
    `('$text evaluates to $result', ({ text, result }) => {
      if (result === null) {
        expect(() => run(text, bindings))
          .toThrow('Method `."op []"()` takes 1 argument; got 2.');
      } else {
        expect(run(text, bindings)).toBe(result);
      }
    });

    test('a spread\'s elements are the arguments, in its place', () => {
      const hash = run('arr.hash(@fid1)', bindings);

      expect(run('arr.hash(...[s])', bindings)).toBe(hash);
      expect(run('arr.hash(...[], s)', bindings)).toBe(hash);
      expect(run('arr.hash(...[], ...[s], ...[])', bindings)).toBe(hash);
      expect(run('arr.hash(...[arr.hash(s).tag])', bindings))
        .toBe(hash);
    });

    test.each`
      text                              | message
      ${'arr.f(...s)'}                  | ${'`s`: Cannot convert a value of class `Symbol` to class `Array`.'}
      ${'arr.hash(...r)'}               | ${'`arr.hash(...r)`: Method `.hash()` takes 1 argument; got 2.'}
      ${'arr.f(...i)'}                  | ${'`i`: Cannot convert a value of class `Int` to class `Array`.'}
      ${'arr.f(...[...[hole]])'}        | ${'`[...[hole]]`: Arguments must not have holes; index 0 is a hole.'}
      ${'arr.f(1, ...[1, hole * (9)])'} | ${'`(1, ...[1, hole * (9)])`: Arguments must not have holes; index 2 is a hole.'}
      ${'arr.f(...[...arr, hole])'}     | ${'`[...arr, hole]`: Arguments must not have holes; index 3 is a hole.'}
      ${'arr.f(...arr[@x])'}             | ${'`arr[@x]`: Index must be an `Int`; got a value of class `Symbol`.'}
      ${'arr.f(...q)'}                  | ${'`q`: Unbound variable: `q`.'}
      ${'arr.hash(...[])'}         | ${'`arr.hash(...[])`: Method `.hash()` takes 1 argument; got 0.'}
      ${'arr.hash(...arr)'}        | ${'`arr.hash(...arr)`: Method `.hash()` takes 1 argument; got 3.'}
      ${'arr.hash(s, ...[s])'}     | ${'`arr.hash(s, ...[s])`: Method `.hash()` takes 1 argument; got 2.'}
      ${'arr.hash(...[1])'}        | ${'`arr.hash(...[1])`: Argument 1 of `.hash()` must be a `Symbol`; got a value of class `Int`.'}
    `('reports $message for $text', ({ text, message }) => {
      expect(() => run(text, bindings)).toThrow(message);
    });

    test.each`
      text                                | message
      ${'arr.f(...arr[@x], arr[@y])'}       | ${'`arr[@x]`:'}
      ${'arr.f(arr[@x], ...arr[@y])'}       | ${'`arr[@x]`:'}
      ${'arr.f(1, ...[...[hole]], arr[@y])'} | ${'`arr[@y]`: Index must be an `Int`; got a value of class `Symbol`.'}
      ${'arr.f(...i, ...[...[hole]])'}    | ${'`i`: Cannot convert a value of class `Int` to class `Array`.'}
      ${'arr.f(...arr)'}                  | ${'Cannot call `.f()` on a value of class `Array`.'}
      ${'(1).hash(...[1, hole, ...[]])'} | ${'`[1, hole, ...[]]`: Arguments must not have holes; index 1 is a hole.'}
    `('arguments are evaluated in order, then checked, before the call: $text', ({ text, message }) => {
      expect(() => run(text, bindings)).toThrow(message);
    });

    test('a long spread is the wrong count, and a long run of holes a hole', () => {
      const one = Fval1Parser.parseOne('1');
      const big = new FabricArray(new Array(1_000_000).fill(one));
      const environment = coreVat.globalEnvironment.with('big', big);

      expect(() => prepare('[1].hash(...big)')
        .evaluate(environment))
        .toThrow('Method `.hash()` takes 1 argument; got 1000000.');
      expect(() => run('arr.hash(1, ...[hole * (4000000000)])', bindings))
        .toThrow('Arguments must not have holes; index 1 is a hole.');
    });
  });

  test.each`
    text                           | names
    ${'a.f(b, c.g(d))'}            | ${['a', 'b', 'c', 'd']}
    ${'a[b][c[d]]'}                | ${['a', 'b', 'c', 'd']}
    ${'a.f([b], (c), { k: d })'}   | ${['a', 'b', 'c', 'd']}
    ${'a[a].f(a)'}                 | ${['a']}
    ${'a.f(1, "x")["y"]'}          | ${['a']}
    ${'[1][b]'}                    | ${['b']}
    ${'a.f(...b, c, ...[d])'}      | ${['a', 'b', 'c', 'd']}
  `('free variables of $text are $names', ({ text, names }) => {
    expect(FreeVariables.of(FlanParser.parseExpression(text)))
      .toStrictEqual(names);
  });
});

describe('`.hash`', () => {
  test('is a method, with no getter of the name and no default algorithm', () => {
    const value = Fval1Parser.parseOne('{ a: [1, "two"] }');
    const want  = value.hash('fid1');

    expect(evaluate('value.hash(@fid1)', '{ a: [1, "two"] }').equals(want))
      .toBe(true);
    expect(evaluate('value["a"][0].hash(@fid1).tag', '{ a: [1] }').string)
      .toBe('fid1');
    expect(evaluate('value.hash(@fid1).hash(@fid1)', '1')
      .equals(Fval1Parser.parseOne('1').hash('fid1').hash('fid1'))).toBe(true);
    expect(() => evaluate('value.hash', '[1]'))
      .toThrow('`value.hash`: Cannot get `.hash` of a value of class `Array`.');
    expect(() => evaluate('value.hash()', '[1]'))
      .toThrow('`value.hash()`: Method `.hash()` takes 1 argument; got 0.');
  });
});

describe('bracket forms and `void`', () => {
  /**
   * Parses a block without braces, and evaluates it with `value` bound.
   *
   * @param {string} text The block's text.
   * @param {string} value The FVAL1 text of the value bound to `value`.
   * @returns {BaseFabricValue} The result.
   */
  const evaluateBlock = (text, value) => withSpanText(text,
    coreVat.prepareExpression(FlanParser.parseBlock(text, 'test')))
    .evaluate(env(value));

  test.each`
    text
    ${'value[k]'}
    ${'value[k]?'}
    ${'value[k] ?? 1'}
    ${'f(?value[k])'}
    ${'(c ? value[a] : value[b]) ?? 1'}
  `('parses `$text` with a call of `op []`, wherever it stands', ({ text }) => {
    /**
     * Gets the names of the calls in a node, depth first.
     *
     * @param {*} node The node.
     * @returns {Array<string>} The names.
     */
    const callNames = (node) => {
      if ((node === null) || (typeof node !== 'object')) {
        return [];
      }

      const parts = Array.isArray(node)
        ? node
        : Object.getOwnPropertyNames(Object.getPrototypeOf(node))
          .filter((name) => (name !== 'constructor') && (name !== 'span'))
          .map((name) => node[name]);
      const own   = (node.kind === 'call') ? [node.name] : [];

      return [...own, ...parts.flatMap(callNames)];
    };

    expect(callNames(FlanParser.parseExpression(text))).toContain('op []');
  });

  test.each`
    text                                                  | value          | expected
    ${'=> value[@a] ?? 0'}                                | ${'{ a: 1 }'}  | ${1n}
    ${'=> value[@b] ?? 0'}                                | ${'{ a: 1 }'}  | ${0n}
    ${'=> value[1] ?? 9'}                                 | ${'[1, hole]'} | ${9n}
    ${'=> value[-1] ?? 9'}                                | ${'[1]'}       | ${9n}
    ${'const g = fn () { => ?value[@b] }; => g() ?? 6'}   | ${'{ a: 1 }'}  | ${6n}
    ${'fn f(k) => ?value[k]; => f(@b) ?? 2'}              | ${'{ a: 1 }'}  | ${2n}
    ${'fn f(k) { return ?value[k] }; => f(@b) ?? 3'}      | ${'{ a: 1 }'}  | ${3n}
    ${'fn f(k) { return ?value[k] }; => f(@a)'}           | ${'{ a: 1 }'}  | ${1n}
    ${'=> (block b { break b ?value[@b] }) ?? 4'}      | ${'{ a: 1 }'}  | ${4n}
    ${'=> (while (true) { break ?value[@b] }) ?? 5'}      | ${'{ a: 1 }'}  | ${5n}
    ${'=> (while (true) { break ?value[@a] })'}           | ${'{ a: 1 }'}  | ${1n}
    ${'fn f() => ?value[@b]; => f() ?? 7'}                | ${'{ a: 1 }'}  | ${7n}
    ${'value[@b]; => 8'}                                  | ${'{ a: 1 }'}  | ${8n}
  `('evaluates `$text` on $value to $expected', ({ text, value, expected }) => {
    expect(/** @type {*} */ (evaluateBlock(text, value)).value).toBe(expected);
  });

  test.each`
    text                                     | message
    ${'=> value[@x][@b] ?? 0'}               | ${'Cannot use an expression which produces `void` as the receiver of a bracket form.'}
    ${'const v = value[@b]; => v'}           | ${'Cannot use an expression which produces `void` as the value of a `const`.'}
    ${'=> ?value[1]'}                        | ${'Record key must be a `Symbol` or a `String`; got a value of class `Int`.'}
  `('reports $message for `$text`', ({ text, message }) => {
    expect(() => evaluateBlock(text, '{ a: 1 }')).toThrow(message);
  });

  test.each`
    text                         | message
    ${'value[?k]'}               | ${'1:7: Unexpected token `?`; expected an expression.'}
  `('reports $message for $text', ({ text, message }) => {
    const parse = () => FlanParser.parseExpression(text);

    expect(parse).toThrow(FlanSyntaxError);
    expect(parse).toThrow(message);
  });

  test.each`
    text                         | message
    ${'=> ?a ?? b'}              | ${'1:7: Cannot use `??` in an operand marked with `?` without parentheses.'}
    ${'=> ?a ? 1 : 2'}           | ${'1:7: Cannot use `?` in an operand marked with `?` without parentheses.'}
    ${'?a + 1'}                  | ${'1:1: Unexpected token `?`; expected an expression.'}
    ${'fn f() { return ?a + 1 }'} | ${'1:20: Cannot use `+` in an operand marked with `?` without parentheses.'}
    ${'while (c) { continue ?a }'} | ${'1:22: Cannot give a value to `continue`.'}
  `('reports $message for the block $text', ({ text, message }) => {
    const parse = () => FlanParser.parseBlock(text);

    expect(parse).toThrow(FlanSyntaxError);
    expect(parse).toThrow(message);
  });
});

describe('optional elements and entries', () => {
  /**
   * Evaluates an expression with `value` bound, giving its FVAL1 text.
   *
   * @param {string} expr The expression.
   * @returns {string} The result's text.
   */
  const textOf = (expr) => Fval1Stringifier.stringify(
    evaluate(expr, '{ a: 1 }'), Fval1Stringifier.COMPACT);

  test.each`
    expr                                       | expected
    ${'[1, ?value[@a], ?value[@z], 2]'}        | ${'[1,1,2]'}
    ${'[?value[@z]]'}                          | ${'[]'}
    ${'{ x: ?value[@a], y: ?value[@z] }'}      | ${'{x:1}'}
    ${'{ a: 2, (@a): ?value[@z] }'}            | ${'{a:2}'}
    ${'{ (@q): ?value[@a] }'}                  | ${'{q:1}'}
  `('evaluates `$expr` to $expected', ({ expr, expected }) => {
    expect(textOf(expr)).toBe(expected);
  });

  test.each`
    text                 | message
    ${'[?a + 1]'}        | ${'1:5: Cannot use `+` in an operand marked with `?` without parentheses.'}
    ${'{ k: ?a ?? b }'}  | ${'1:9: Cannot use `??` in an operand marked with `?` without parentheses.'}
    ${'[...?a]'}         | ${'1:5: Unexpected token `?`; expected an expression.'}
  `('reports $message for $text', ({ text, message }) => {
    const parse = () => FlanParser.parseExpression(text);

    expect(parse).toThrow(FlanSyntaxError);
    expect(parse).toThrow(message);
  });
});

describe('shorthand entries of a record literal', () => {
  /**
   * Evaluates an expression with `value` bound, giving its FVAL1 text.
   *
   * @param {string} expr The expression.
   * @returns {string} The result's text.
   */
  const textOf = (expr) => Fval1Stringifier.stringify(
    evaluate(expr, '{ a: 1 }'), Fval1Stringifier.COMPACT);

  test.each`
    expr                                       | expected
    ${'{ :value }'}                            | ${'{value:{a:1}}'}
    ${'{ :?value }'}                           | ${'{value:{a:1}}'}
    ${'{ x: 1, :value, ...value }'}            | ${'{a:1,value:{a:1},x:1}'}
    ${'{ :value, (@value): 2 }'}               | ${'{value:2}'}
    ${'{ :value, value: delete }'}             | ${'{}'}
    ${'{ :#ident("value") }'}                  | ${'{value:{a:1}}'}
    ${'{ : value }'}                           | ${'{value:{a:1}}'}
    ${'{ const ?v = value[@z]; => { :?v, w: 1 } }'} | ${'{w:1}'}
  `('evaluates `$expr` to $expected', ({ expr, expected }) => {
    expect(textOf(expr)).toBe(expected);
  });

  test.each`
    text                 | message
    ${'{ a }'}           | ${'1:3: A record entry needs a `:`; write `:a` for `a: a`.'}
    ${'{ x: 1, a, y: 2 }'} | ${'1:9: A record entry needs a `:`; write `:a` for `a: a`.'}
    ${'{ :true }'}       | ${'1:4: Cannot use `true` as a name: it is a reserved word.'}
    ${'{ :a.b }'}        | ${'1:5: Unexpected token `.`; expected `,` or `}`.'}
    ${'{ :1 }'}          | ${'1:4: Unexpected token `1`; expected an identifier.'}
    ${'{ a: 1, :a }'}    | ${'1:9: Duplicate key: `a`.'}
    ${'{ :a, :?a }'}     | ${'1:7: Duplicate key: `a`.'}
  `('reports $message for $text', ({ text, message }) => {
    const parse = () => FlanParser.parseExpression(text);

    expect(parse).toThrow(FlanSyntaxError);
    expect(parse).toThrow(message);
  });
});

describe('indexed entries of an array literal', () => {
  /**
   * Evaluates an expression with `value` bound, giving its FVAL1 text.
   *
   * @param {string} expr The expression.
   * @returns {string} The result's text.
   */
  const textOf = (expr) => Fval1Stringifier.stringify(
    evaluate(expr, '{ a: 1 }'), Fval1Stringifier.COMPACT);

  test.each`
    expr                                       | expected
    ${'[0: @a]'}                               | ${'[@a]'}
    ${'[1, 2, 0: @x, 4: @y]'}                  | ${'[@x,2,hole*2,@y]'}
    ${'[1, 2, 0: @x, 0: @y]'}                  | ${'[@y,2]'}
    ${'[1, 2, 1: hole]'}                       | ${'[1,hole]'}
    ${'[1, 3: hole]'}                          | ${'[1,hole*3]'}
    ${'[...[1, 2], (value[@a]): @m]'}          | ${'[1,@m]'}
    ${'[1, 2, 0: ?value[@a]]'}                 | ${'[1,2]'}
    ${'[1, 2, 0: ?value[@z]]'}                 | ${'[1,2]'}
    ${'[1, 3: ?value[@z]]'}                    | ${'[1]'}
    ${'[0: [1, 1: 2]]'}                        | ${'[[1,2]]'}
    ${'[true ? 1 : 2]'}                        | ${'[1]'}
  `('evaluates `$expr` to $expected', ({ expr, expected }) => {
    expect(textOf(expr)).toBe(expected);
  });

  test.each`
    text                 | message
    ${'[@a: 1]'}         | ${"1:2: An indexed entry's index must be an `int` literal or in parentheses."}
    ${'[1.5: 1]'}        | ${"1:2: An indexed entry's index must be an `int` literal or in parentheses."}
    ${'[x: 1]'}          | ${"1:2: An indexed entry's index must be an `int` literal or in parentheses."}
    ${'[x : 1]'}         | ${"1:4: An indexed entry's index must be an `int` literal or in parentheses."}
    ${'[n + 1: 1]'}      | ${"1:7: An indexed entry's index must be an `int` literal or in parentheses."}
    ${'[[1]: 1]'}        | ${"1:2: An indexed entry's index must be an `int` literal or in parentheses."}
    ${'[-1: 1]'}         | ${"1:2: An indexed entry's index must not be negative; got `-1`."}
    ${'[0: 1, 2]'}       | ${'1:8: Cannot use an element after an indexed entry; indexed entries come last in an array literal.'}
    ${'[0: 1, ...a]'}    | ${'1:8: Cannot use a spread after an indexed entry; indexed entries come last in an array literal.'}
    ${'[0: 1, hole]'}    | ${'1:8: Cannot use a run of holes after an indexed entry; indexed entries come last in an array literal.'}
    ${'[0: ?a ?? b]'}    | ${'1:8: Cannot use `??` in an operand marked with `?` without parentheses.'}
  `('reports $message for $text', ({ text, message }) => {
    const parse = () => FlanParser.parseExpression(text);

    expect(parse).toThrow(FlanSyntaxError);
    expect(parse).toThrow(message);
  });
});
