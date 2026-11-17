import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { BaseFabricValue } from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError, FabrivalSyntaxError } from '@this/error';
import { Environment, Expression } from '@this/expression';
import { Fid1 } from '@this/hash-fid1';
import { Sha256 } from '@this/sha256';

const env = (text) => Environment.EMPTY.with('value', Fval1Parser.parseOne(text));

const evaluate = (expr, text) => Expression.parse(expr).evaluate(env(text));

/**
 * Gets the name of an expression's variable base.
 *
 * @param {Expression} expression The expression.
 * @returns {string} The name.
 */
const baseName = (expression) =>
  /** @type {{ name: string }} */ (expression.base).name;

beforeAll(async () => {
  BaseFabricValue.registerHashAlgorithm(Fid1);
  await Sha256.init();
});

describe('parse()', () => {
  test('accepts whitespace between tokens', () => {
    expect(Expression.parse(' value [ 1 ] . length ').stepCount).toBe(2);
  });

  test.each([
    [''],
    [';'],
    ['fval1: 1'],
    ['[a@b]'],
    ['value.'],
    ['value['],
    ['value[1.5]'],
    ['value[a]'],
    ['value.1'],
    ['value 1'],
    ['a@b'],
    ['value.1abc'],
    ['value[1 2]']
  ])('throws a syntax error for %s', (text) => {
    expect(() => Expression.parse(text)).toThrow(FabrivalSyntaxError);
  });

  test.each`
    text          | message
    ${''}         | ${'1:1: Expected a variable or a literal.'}
    ${';'}        | ${'1:1: Unexpected token `;`; expected a variable or a literal.'}
    ${'fval1: 1'} | ${'1:1: Format prefix `fval1:` is not allowed in an expression.'}
    ${'fval1:1'}  | ${'1:1: Format prefix `fval1:` is not allowed in an expression.'}
    ${'fval2: 1'} | ${'1:1: Format prefix `fval2:` is not allowed in an expression.'}
    ${'[a@b]'}    | ${'1:2: Not an identifier: `a@b`.'}
    ${'[Tag@1]'}  | ${'1:2: Not an identifier: `Tag@1`.'}
    ${'1.type'}   | ${'1:1: Invalid number: `1.type`.'}
    ${'[1e400]'}  | ${'1:2: Number out of range: `1e400`.'}
    ${'1e-400'}   | ${'1:1: Number out of range: `1e-400`.'}
    ${'[1,'}      | ${'1:4: Expected a value.'}
    ${'value.'}   | ${'1:7: Expected an identifier or a string.'}
    ${'value.1'}  | ${'1:6: Unexpected token `.1`; expected `[`, `.`, or end of expression.'}
    ${'value[a]'} | ${'1:7: Unexpected token `a`; expected `string` or `int` key.'}
    ${'value['}   | ${'1:7: Expected `string` or `int` key.'}
    ${'value 1'}  | ${'1:7: Unexpected token `1`; expected `[`, `.`, or end of expression.'}
  `('reports $message for $text', ({ text, message }) => {
    expect(() => Expression.parse(text)).toThrow(message);
  });
});

describe('parseList()', () => {
  test('parses one or more `;`-separated expressions, trailing `;` allowed', () => {
    expect(Expression.parseList('value').map((e) => e.stepCount))
      .toStrictEqual([0]);
    expect(Expression.parseList('value.type; value[1]').map((e) => e.stepCount))
      .toStrictEqual([1, 1]);
    expect(Expression.parseList('value.type;value[1][2];').map((e) => e.stepCount))
      .toStrictEqual([1, 2]);
    expect(Expression.parseList(' value ; value ; ').length).toBe(2);
  });

  test('does not split on a `;` inside a string literal', () => {
    const list = Expression.parseList('value["a;b"]; value.type');

    expect(list.length).toBe(2);
    expect(list[0].evaluate(env('{ "a;b": 5 }')).value)
      .toBe(5n);
  });

  test('throws a syntax error for an empty list or an empty element, with a location', () => {
    expect(() => Expression.parseList(''))
      .toThrow('1:1: Expected a variable or a literal.');
    expect(() => Expression.parseList(';value'))
      .toThrow('1:1: Unexpected token `;`; expected a variable or a literal.');
    expect(() => Expression.parseList('value;;value'))
      .toThrow('1:7: Unexpected token `;`; expected a variable or a literal.');
    expect(() => Expression.parseList('value;;'))
      .toThrow('1:7: Unexpected token `;`; expected a variable or a literal.');
    expect(() => Expression.parseList('value.type; value['))
      .toThrow('1:19: Expected `string` or `int` key.');
    expect(() => Expression.parseList('value value'))
      .toThrow('1:7: Unexpected token `value`; expected `[`, `.`, `;`, a line break, or end of expression.');
  });

  test('`parse()` takes exactly one expression', () => {
    expect(() => Expression.parse('value; value'))
      .toThrow('Unexpected token `;`; expected `[`, `.`, or end of expression.');
  });
});

describe('line breaks in an expression list', () => {
  /**
   * Parses a list and gets the text of each expression's result, compact.
   *
   * @param {string} text The list.
   * @returns {Array<string>} The results.
   */
  const results = (text) => Expression.parseList(text).map((e) =>
    Fval1Stringifier.stringify(e.evaluate(env('{ a: [1, 2], b: "xy" }')),
      Fval1Stringifier.COMPACT));

  test.each`
    text                                    | expected
    ${'value["a"]\nvalue["b"]'}             | ${['[1,2]', '"xy"']}
    ${'value["a"]\r\nvalue["b"]'}           | ${['[1,2]', '"xy"']}
    ${'value["a"]\rvalue["b"]'}             | ${['[1,2]', '"xy"']}
    ${'value["a"]\n\n\nvalue["b"]'}         | ${['[1,2]', '"xy"']}
    ${'\n// c\nvalue.size\n\n// d\n'}       | ${['2']}
    ${'value.size; value.type\nvalue["b"]'} | ${['2', '@record', '"xy"']}
    ${'value.size;\nvalue.type'}            | ${['2', '@record']}
    ${'value.size // c\nvalue.type'}        | ${['2', '@record']}
  `('a line break ends an expression: $text', ({ text, expected }) => {
    expect(results(text)).toStrictEqual(expected);
  });

  test.each`
    text                    | expected
    ${'value\n[1, 2]'}      | ${['{a:[1,2],b:"xy"}', '[1,2]']}
    ${'value\n["b"]'}       | ${['{a:[1,2],b:"xy"}', '["b"]']}
    ${'value["a"]\n(3)'}    | ${['[1,2]', '3']}
    ${'value.size\n.5'}     | ${['2', '0.5']}
  `('a line that begins with `[` or `(` begins a new expression: $text', ({ text, expected }) => {
    expect(results(text)).toStrictEqual(expected);
  });

  test('a `(` on the line after a method name is not its call', () => {
    expect(Expression.parseList('value.hashUsing\n(@fid1)').length).toBe(2);
    expect(() => results('value.hashUsing // c\n(@fid1)'))
      .toThrow('In step `.hashUsing`: Cannot get `.hashUsing` of a value of type `record`.');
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
    ${'value.hashUsing(\n@fid1\n).blob.length'}  | ${['32']}
    ${'value /* a\nb */ .size'}                | ${['2']}
    ${'[...\nvalue\n["a"]\n, 3\n]'}            | ${['[1,2,3]']}
    ${'{\n...\nvalue\n,\nc: 1\n}'}            | ${['{a:[1,2],b:"xy",c:1}']}
    ${'[...value["a"]\n]\n[...[]]'}           | ${['[1,2]', '[]']}
    ${'[\nvalue["b"]\n,\nvalue\n.size\n]'}     | ${['["xy",2]']}
    ${'{ a: value\n["b"], b: "x"\n.length\n}'} | ${['{a:"xy",b:1}']}
    ${'[void *\nvalue.size\n]'}               | ${['[void*2]']}
  `('a line break inside a delimiter or a block comment is whitespace: $text', ({ text, expected }) => {
    expect(results(text)).toStrictEqual(expected);
  });

  test.each`
    text                      | message
    ${'value\n.size'}         | ${'2:1: Unexpected token `.`; expected a variable or a literal.'}
    ${'[1, 2]\n.length'}      | ${'2:1: Unexpected token `.`; expected a variable or a literal.'}
    ${'value.\nsize'}         | ${'1:7: Expected an identifier or a string.'}
    ${'value. // c\nsize'}    | ${'1:12: Expected an identifier or a string.'}
    ${'#T@1\n(1)'}            | ${'1:5: Expected `(`, `[`, or `{`.'}
    ${'#(@T@1)\n(1)'}         | ${'1:8: Expected `(`, `[`, or `{`.'}
    ${'#0x\n[00]'}            | ${'1:4: Expected `[`.'}
    ${'value\n)'}             | ${'2:1: Unexpected token `)`; expected a variable or a literal.'}
    ${'...value'}             | ${'1:1: Unexpected token `...`; expected a variable or a literal.'}
    ${'value\n...value'}      | ${'2:1: Unexpected token `...`; expected a variable or a literal.'}
  `('an expression incomplete at a line break is an error there: $text', ({ text, message }) => {
    expect(() => Expression.parseList(text)).toThrow(message);
  });

  test.each`
    text                   | message
    ${'value;\n;value'}    | ${'2:1: Unexpected token `;`; expected a variable or a literal.'}
    ${'value\n;value'}     | ${'2:1: Unexpected token `;`; expected a variable or a literal.'}
    ${'value\n;'}          | ${'2:1: Unexpected token `;`; expected a variable or a literal.'}
    ${';\nvalue'}          | ${'1:1: Unexpected token `;`; expected a variable or a literal.'}
    ${'\n\n'}              | ${'3:1: Expected a variable or a literal.'}
    ${'// c\n'}            | ${'2:1: Expected a variable or a literal.'}
  `('a `;` must follow an expression on its line: $text', ({ text, message }) => {
    expect(() => Expression.parseList(text)).toThrow(message);
  });

  test.each`
    text                         | message
    ${'value value'}             | ${'1:7: Unexpected token `value`; expected `[`, `.`, `;`, a line break, or end of expression.'}
    ${'value /* c */ value'}     | ${'1:15: Unexpected token `value`; expected `[`, `.`, `;`, a line break, or end of expression.'}
    ${'value["a"] (1)'}          | ${'1:12: Unexpected token `(`; expected `[`, `.`, `;`, a line break, or end of expression.'}
    ${'(value\nvalue)'}          | ${'2:1: Unexpected token `value`; expected `[`, `.`, or `)`.'}
  `('two expressions on one line need a `;`: $text', ({ text, message }) => {
    expect(() => Expression.parseList(text)).toThrow(message);
  });

  test('reads the same from text delivered a character at a time', () => {
    const text = 'value["a"]\r\n( value\n.size ) /* c\r */ .type\n["b"]\n(1);2';
    const list = Expression.parseList(text[Symbol.iterator]());

    expect(list.map((e) => e.stepCount)).toStrictEqual([1, 1, 0, 0, 0]);
  });

  test('`parse()` takes a line break as whitespace', () => {
    expect(Expression.parse('value\n["a"]\n.length').stepCount).toBe(2);
    expect(Expression.parse('value.hashUsing\n(@fid1)').stepCount).toBe(1);
  });
});

describe('literal bases', () => {
  test.each`
    text                               | typeName       | steps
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
    ${'#T@1(2)'}                       | ${'instance'}  | ${0}
    ${'#EpochDay@1(7)'}                | ${'instance'}  | ${0}
    ${'#0x [0102]'}                 | ${'blob'}      | ${0}
    ${'#base64 [x: AAEC]'}          | ${'hash'}      | ${0}
    ${'[1, 2].length'}                 | ${'int'}       | ${1}
    ${'"漢字".displayWidth'}            | ${'int'}       | ${1}
    ${'{ a: [1] }["a"][0]'}            | ${'int'}       | ${2}
    ${'#T@1 { x: 2 }.payload["x"]'}    | ${'int'}     | ${2}
    ${'#0x [0102].hash'}            | ${'hash'}      | ${1}
    ${'[1].hashUsing(@fid1)'}          | ${'hash'}      | ${1}
    ${'1 .type'}                       | ${'symbol'}    | ${1}
    ${'1. .type'}                      | ${'symbol'}    | ${1}
    ${' /* c */ [ 1 /* d */ ] .length '} | ${'int'}     | ${1}
  `('parses $text as a literal base with $steps step(s)', ({ text, typeName, steps }) => {
    const expression = Expression.parse(text);

    expect(expression.base).toBeInstanceOf(BaseFabricValue);
    expect(expression.stepCount).toBe(steps);
    expect(expression.evaluate(env('"ignored"')).typeName).toBe(typeName);
  });

  test.each`
    text                         | steps | result
    ${'(1).type'}                | ${1}  | ${'@int'}
    ${'(-42).type'}              | ${1}  | ${'@int'}
    ${'(1.5).type'}              | ${1}  | ${'@float'}
    ${'((1)).type'}              | ${1}  | ${'@int'}
    ${'(((1))).type'}            | ${1}  | ${'@int'}
    ${'(1)'}                     | ${0}  | ${'1'}
    ${'( 1 )'}                   | ${0}  | ${'1'}
    ${'( /* c */ 1 /* d */ )'}   | ${0}  | ${'1'}
    ${'(value["a"]).length'}     | ${1}  | ${'2'}
    ${'((value)["a"])[1]'}       | ${1}  | ${'2'}
    ${'(value["a"][0]).type'}    | ${1}  | ${'@int'}
    ${'([1, 2].length).type'}    | ${1}  | ${'@int'}
    ${'(value).type'}            | ${1}  | ${'@record'}
    ${'("x".displayWidth)'}      | ${0}  | ${'1'}
  `('parses $text as a parenthesized base with $steps step(s) after it',
    ({ text, steps, result }) => {
      const expression = Expression.parse(text);

      expect(expression.base).toBeInstanceOf(Expression);
      expect(expression.stepCount).toBe(steps);
      expect(expression.evaluate(env('{ a: [1, 2] }'))
        .equals(Fval1Parser.parseOne(result))).toBe(true);
    });

  test.each`
    text          | message
    ${'()'}       | ${'1:2: Unexpected token `)`; expected a variable or a literal.'}
    ${'(1; 2)'}   | ${'1:3: Unexpected token `;`; expected `[`, `.`, or `)`.'}
    ${'(1'}       | ${'1:3: Expected `[`, `.`, or `)`.'}
    ${'1)'}       | ${'1:2: Unexpected token `)`; expected `[`, `.`, or end of expression.'}
    ${'('}        | ${'1:2: Expected a variable or a literal.'}
    ${'(1).'}     | ${'1:5: Expected an identifier or a string.'}
    ${'((1)'}     | ${'1:5: Expected `[`, `.`, or `)`.'}
    ${'(1))'}     | ${'1:4: Unexpected token `)`; expected `[`, `.`, or end of expression.'}
  `('throws a syntax error for $text: $message', ({ text, message }) => {
    expect(() => Expression.parse(text)).toThrow(FabrivalSyntaxError);
    expect(() => Expression.parse(text)).toThrow(message);
  });

  test('a parenthesized variable is a reference; a literal is not', () => {
    expect(Expression.parse('(value).type').freeVariables).toStrictEqual(['value']);
    expect(Expression.parse('((x["a"]))').freeVariables).toStrictEqual(['x']);
    expect(Expression.parse('(1).type').freeVariables).toStrictEqual([]);
    expect(Expression.parse('value').freeVariables).toStrictEqual(['value']);
    expect(Expression.parse('[1]').freeVariables).toStrictEqual([]);
    expect(Expression.parse('((1))').evaluate(Environment.EMPTY).value).toBe(1n);
    expect(() => Expression.parse('(value)').evaluate(Environment.EMPTY))
      .toThrow('Unbound variable: `value`.');
  });

  test('reports a runtime error inside parentheses once, naming its step', () => {
    expect(() => evaluate('(value[5])[0]', '[1]'))
      .toThrow('In step `[5]`: Index 5 out of range (length 1).');
    expect(() => evaluate('(value)[5]', '[1]'))
      .toThrow('In step `[5]`: Index 5 out of range (length 1).');
    expect(() => evaluate('("x".displayWidth)[0]', '[1]'))
      .toThrow('In step `[0]`: Cannot index a value of type `int`.');
  });

  test('`value` is a variable like any other', () => {
    expect(baseName(Expression.parse('value'))).toBe('value');
    expect(baseName(Expression.parse('value.type'))).toBe('value');
  });

  test('evaluates from the literal, ignoring the given value', () => {
    expect(evaluate('[10, 20][1]', '[1, 2]').value).toBe(20n);
    expect(evaluate('{ a: 1 }["a"]', '"x"').value).toBe(1n);
    expect(Expression.parse('"abc"').base.equals(Fval1Parser.parseOne('"abc"')))
      .toBe(true);
  });

  test('may be evaluated in the empty environment; the environment is checked', () => {
    expect(Expression.parse('[1].length').evaluate(Environment.EMPTY).value).toBe(1n);
    expect(() => Expression.parse('[1]').evaluate(null))
      .toThrow(FabrivalArgumentError);
    expect(() => Expression.parse('[1]').evaluate(Fval1Parser.parseOne('1')))
      .toThrow(FabrivalArgumentError);
    expect(() => Expression.parse('value').evaluate(Environment.EMPTY))
      .toThrow(FabrivalRuntimeError);
  });

  test('reports a runtime error in a step on a literal as usual', () => {
    expect(() => evaluate('[1][5]', '1'))
      .toThrow('In step `[5]`: ');
    expect(() => evaluate('1[0]', '1'))
      .toThrow('In step `[0]`: Cannot index a value of type `int`.');
  });

  test('lists mix literals and variables', () => {
    const list = Expression.parseList('"a;b".length; value');

    expect(list.length).toBe(2);
    expect(list[0].base).toBeInstanceOf(BaseFabricValue);
    expect(baseName(list[1])).toBe('value');
  });
});

describe('record keys in the tag syntax', () => {
  test('are read in a literal, a construction, and a parenthesized payload', () => {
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

  test('leave the steps after a record as steps', () => {
    expect(Fval1Stringifier.stringify(evaluate('{ a.b@1: 1, c: 2 }.size', '1')))
      .toBe('2');
  });

  test('are syntax errors in the generic ways when not in the tag syntax', () => {
    expect(() => Expression.parse('{ a.b: 1 }'))
      .toThrow('1:3: Invalid record key: `a.b`.');
    expect(() => Expression.parse('{ (value): 1, a .b@1: 1 }'))
      .toThrow('1:17: Unexpected token `.`; expected `:`.');
    expect(() => Expression.parse('{ @sym: 1 }'))
      .toThrow('1:3: Unexpected token `@sym`; expected a record key.');
  });
});

describe('variables', () => {
  test.each([
    ['value'], ['x'], ['value1'], ['v'], ['Value'], ['a1b2'], ['foo'],
    ['a_b'], ['_'], ['__'], ['_x'], ['_1'], ['x_'], ['a__b'], ['_true'],
    ['true_'], ['__proto__']
  ])('parses %s as a variable', (name) => {
    const expression = Expression.parse(`${name}.type`);

    expect(baseName(expression)).toBe(name);
    expect(expression.freeVariables).toStrictEqual([name]);
    expect(expression.evaluate(Environment.EMPTY.with(name, Fval1Parser.parseOne('[1]')))
      .string).toBe('array');
  });

  test.each([
    ['true', 'boolean'], ['false', 'boolean'], ['null', 'null'],
    ['undefined', 'undefined'], ['infinity', 'float'], ['nan', 'float']
  ])('keeps the reserved word %s a literal', (word, typeName) => {
    const expression = Expression.parse(`${word}.type`);

    expect(expression.base).toBeInstanceOf(BaseFabricValue);
    expect(expression.freeVariables).toStrictEqual([]);
    expect(expression.evaluate(Environment.EMPTY).string).toBe(typeName);
  });

  test('`void` is reserved, not a variable', () => {
    expect(() => Expression.parse('void')).toThrow('Unexpected word: `void`.');
    expect(() => Expression.parse('void.type')).toThrow(FabrivalSyntaxError);
  });

  test('a word which is not an identifier is a syntax error', () => {
    expect(() => Expression.parse('a@b')).toThrow('Not an identifier: `a@b`.');
    expect(() => Expression.parse('Tag@1')).toThrow('Not an identifier: `Tag@1`.');
  });

  test.each`
    text            | message
    ${'a@.type'}    | ${'1:1: Not an identifier: `a@`.'}
    ${'x@0'}        | ${'1:1: Not an identifier: `x@0`.'}
    ${'(_1@b)'}     | ${'1:2: Not an identifier: `_1@b`.'}
    ${'value; a@1'} | ${'1:8: Not an identifier: `a@1`.'}
  `('a word almost an identifier is a syntax error where it is written: $text', ({ text, message }) => {
    expect(() => Expression.parseList(text)).toThrow(message);
  });

  test('a variable name is an identifier of up to 100 characters', () => {
    const name        = 'v'.repeat(100);
    const value       = Fval1Parser.parseOne('[1]');
    const environment = Environment.EMPTY.with(name, value);

    expect(Expression.parse(name).evaluate(environment)).toBe(value);
    expect(Expression.parse(`${name}.type`).freeVariables).toStrictEqual([name]);
    expect(() => Expression.parse(`${name}v.type`))
      .toThrow(`1:1: Not an identifier: \`${name}v\`.`);
    expect(() => Expression.parse(`(${name}v)`))
      .toThrow(`1:2: Not an identifier: \`${name}v\`.`);
  });

  test('lists free variables once each, in order of first appearance', () => {
    const list = Expression.parseList('b; (a)[0]; b.type; [1]; ((c))');
    const names = list.flatMap((e) => e.freeVariables);

    expect(names).toStrictEqual(['b', 'a', 'b', 'c']);
    expect(Object.isFrozen(list[0].freeVariables)).toBe(true);
  });

  test('evaluates against an environment with several bindings', () => {
    const environment = Environment.EMPTY
      .with('a', Fval1Parser.parseOne('[10, 20]'))
      .with('b', Fval1Parser.parseOne('{ x: "y" }'));

    expect(Expression.parse('a[1]').evaluate(environment).value).toBe(20n);
    expect(Expression.parse('b["x"]').evaluate(environment).value).toBe('y');
    expect(Expression.parse('(a).length').evaluate(environment).value).toBe(2n);
  });

  test('an unbound variable is a runtime error, not wrapped as a step', () => {
    const environment = Environment.EMPTY.with('a', Fval1Parser.parseOne('1'));

    expect(() => Expression.parse('b').evaluate(environment))
      .toThrow('Unbound variable: `b`.');
    expect(() => Expression.parse('b.type').evaluate(environment))
      .toThrow('Unbound variable: `b`.');
    expect(() => Expression.parse('(b).type').evaluate(environment))
      .toThrow('Unbound variable: `b`.');
  });
});

describe('evaluate()', () => {
  test('applies steps left to right', () => {
    expect(evaluate('value[1]["x"][2]', '[null, { x: [0, 10, 20] }]').value).toBe(20n);
  });

  test('yields ordinary values from getters', () => {
    expect(evaluate('value.tag.type', '#Abc@1(1)').string).toBe('symbol');
    expect(evaluate('value.tag.string', '#Abc@1(1)').value).toBe('Abc@1');
    expect(evaluate('value.blob.length', '#base64 [x: AAEC]').value).toBe(3n);
    expect(evaluate('value.string', '@florp').value).toBe('florp');
    expect(evaluate('value.type', '1').string).toBe('int');
    expect(evaluate('value.type.string', '1').value).toBe('int');
    expect(evaluate('value.type.type.type', '1').string).toBe('symbol');
  });

  test('indexes strings by code point', () => {
    expect(evaluate('value[1]', '"a\u{1f600}b"').value).toBe('\u{1f600}');
    expect(evaluate('value.length', '"a\u{1f600}b"').value).toBe(3n);
    expect(evaluate('value.displayWidth', '"a\u{1f600}b"').value).toBe(4n);
    expect(evaluate('value.displayWidth', '"\u{6f22}\u{5b57} e\u{301}"').value)
      .toBe(6n);
  });

  test('names the failing step in the error, with its inner whitespace', () => {
    expect(() => evaluate('value[0].florp', '[1]')).toThrow(/In step `\.florp`/);
    expect(() => evaluate('value [ 5 ]', '[1]')).toThrow('In step `[ 5 ]`: Index 5 out of range (length 1).');
  });

  test('throws an argument error for a non-value', () => {
    expect(() => Expression.parse('value').evaluate(1n)).toThrow(FabrivalArgumentError);
  });

  test.each([
    ['value[1]', '{ 1: "one" }'],
    ['value["1"]', '[0, 1]'],
    ['value[0]', '[void]'],
    ['value[2]', '[0, 1]'],
    ['value[-1]', '[0, 1]'],
    ['value.length', '{}'],
    ['value.size', '1'],
    ['value.florp', '[]'],
    ['value["a"]', '{ b: 1 }']
  ])('reports a runtime error for %s on %s', (expr, text) => {
    expect(() => evaluate(expr, text)).toThrow(FabrivalRuntimeError);
  });
});

describe('method steps', () => {
  test('parse with any value as an argument, and whitespace', () => {
    expect(Expression.parse('value.hashUsing(@fid1)').stepCount).toBe(1);
    expect(Expression.parse('value . hashUsing ( @fid1 )').stepCount).toBe(1);
    expect(Expression.parse('value.f()').stepCount).toBe(1);
    expect(Expression.parse('value.f(1, "a", [1, { b: 2 }], @s)').stepCount)
      .toBe(1);
    expect(Expression.parse('value.f(#T@1(1)).g["x"].h(1)').stepCount)
      .toBe(4);
  });

  test.each`
    text                  | message
    ${'value.f('}         | ${'1:9: Expected a value.'}
    ${'value.f(1'}        | ${'1:10: Expected `,` or `)`.'}
    ${'value.f(1,'}       | ${'1:11: Expected a value.'}
    ${'value.f(1,)'}      | ${'1:11: Unexpected token `)`; expected a value.'}
    ${'value.f(,)'}       | ${'1:9: Unexpected token `,`; expected a value.'}
    ${'value.f(1 2)'}     | ${'1:11: Unexpected token `2`; expected `,` or `)`.'}
    ${'value.f(1)x'}      | ${'1:11: Unexpected token `x`; expected `[`, `.`, or end of expression.'}
    ${'value.f(a)'}       | ${'1:9: Unexpected word: `a`.'}
    ${'value.f([1,)'}     | ${'1:12: Unexpected token `)`; expected a value.'}
    ${'value.f(1)('}      | ${'1:11: Unexpected token `(`; expected `[`, `.`, or end of expression.'}
  `('reports $message for $text', ({ text, message }) => {
    expect(() => Expression.parse(text)).toThrow(FabrivalSyntaxError);
    expect(() => Expression.parse(text)).toThrow(message);
  });

  test('hashes with the named algorithm after checking the argument', () => {
    const hash = evaluate('value.hashUsing(@fid1)', '[1]');

    expect(hash.typeName).toBe('hash');
    expect(hash.tag.typeName).toBe('symbol');
    expect(hash.tag.string).toBe('fid1');
    expect(hash.equals(Fid1.hash(Fval1Parser.parseOne('[1]')))).toBe(true);
    expect(evaluate('value.hashUsing(@fid1).tag', '[1]').string).toBe('fid1');
    expect(evaluate('value.hashUsing(@"fid1")', '[1]').equals(hash)).toBe(true);
    expect(() => evaluate('value.hashUsing(@md5)', '1'))
      .toThrow('In step `.hashUsing(@md5)`: Unknown hash algorithm: `md5`.');
    expect(() => evaluate('value.hashUsing(1)', '"x"'))
      .toThrow('Argument 1 of `.hashUsing()` must be a value of type `symbol`; got `int`.');
    expect(() => evaluate('value.hashUsing("fid1")', '"x"'))
      .toThrow('In step `.hashUsing("fid1")`: Argument 1 of `.hashUsing()` must be a value of type `symbol`; got `string`.');
  });

  test('a name after `.` may be a string, standing for any name', () => {
    expect(evaluate('value."length"', '[1, 2]').value).toBe(2n);
    expect(evaluate('value."[]"(1)', '[1, 2]').value).toBe(2n);
    expect(evaluate('value."[]"("a")', '{ a: 3 }').value).toBe(3n);
    expect(evaluate('value."hashUsing"(@fid1).tag', '[1]').string).toBe('fid1');
    expect(evaluate('value."hash".type', '[1]').string).toBe('hash');
    expect(() => evaluate('value."constructor"', '[1]'))
      .toThrow('In step `."constructor"`: Cannot get `.constructor` of a value of type `array`.');
    expect(() => evaluate('value."[]"', '[1]'))
      .toThrow('In step `."[]"`: Cannot get `."[]"` of a value of type `array`.');
    expect(() => evaluate('value."no such"', '[1]'))
      .toThrow('In step `."no such"`: Cannot get `."no such"` of a value of type `array`.');
    expect(() => evaluate('value."[]"(1)', '1'))
      .toThrow('In step `."[]"(1)`: Cannot call `."[]"()` on a value of type `int`.');
    expect(() => evaluate('value."[]"(1, 2)', '[1]'))
      .toThrow('In step `."[]"(1, 2)`: Method `."[]"()` takes 1 argument; got 2.');
    expect(() => evaluate('value[1]', '1'))
      .toThrow('In step `[1]`: Cannot index a value of type `int`.');
    expect(() => Expression.parse('value.('))
      .toThrow('Unexpected token `(`; expected an identifier or a string.');
    expect(() => Expression.parse('value."x'))
      .toThrow(FabrivalSyntaxError);
  });

  test('a name after `.` is an identifier of up to 100 characters', () => {
    const name = 'n'.repeat(100);

    expect(() => evaluate(`value.${name}`, '[1]'))
      .toThrow(`In step \`.${name}\`: Cannot get \`.${name}\` of a value of type \`array\`.`);
    expect(() => evaluate(`value.${name}()`, '[1]'))
      .toThrow(`In step \`.${name}()\`: Cannot call \`.${name}()\` on a value of type \`array\`.`);
    expect(() => Expression.parse(`value.${name}n`))
      .toThrow(`1:7: Not an identifier: \`${name}n\`.`);
    expect(() => Expression.parse(`value.${name}n()`))
      .toThrow(`1:7: Not an identifier: \`${name}n\`.`);
  });

  test('a variable name of up to 100 characters may have `_` in it', () => {
    const name  = `_${'_'.repeat(98)}x`;
    const value = Fval1Parser.parseOne('[1]');

    expect(name.length).toBe(100);
    expect(Fval1Stringifier.stringify(Expression.parse(`${name}.type`)
      .evaluate(Environment.EMPTY.with(name, value)), Fval1Stringifier.COMPACT))
      .toBe('@array');
    expect(() => Expression.parse(`_${name}`))
      .toThrow(`1:1: Not an identifier: \`_${name}\`.`);
    expect(() => Expression.parse(`value._${name}`))
      .toThrow(`1:7: Not an identifier: \`_${name}\`.`);
  });

  test.each`
    text                | message
    ${'value.a@b'}      | ${'1:7: Not an identifier: `a@b`.'}
    ${'value.Tag@1'}    | ${'1:7: Not an identifier: `Tag@1`.'}
    ${'value.x@0()'}    | ${'1:7: Not an identifier: `x@0`.'}
    ${'value.type.a1@'} | ${'1:12: Not an identifier: `a1@`.'}
  `('a word almost an identifier after `.` is a syntax error: $text', ({ text, message }) => {
    expect(() => Expression.parse(text)).toThrow(message);
  });

  test.each`
    text              | message
    ${'value.a_b'}    | ${'In step `.a_b`: Cannot get `.a_b` of a value of type `array`.'}
    ${'value._'}      | ${'In step `._`: Cannot get `._` of a value of type `array`.'}
    ${'value._x()'}   | ${'In step `._x()`: Cannot call `._x()` on a value of type `array`.'}
    ${'value.__proto__'} | ${'In step `.__proto__`: Cannot get `.__proto__` of a value of type `array`.'}
  `('a getter or method name with `_` in it is a name like any other: $text', ({ text, message }) => {
    expect(() => evaluate(text, '[1]')).toThrow(message);
  });

  test('resolves a method on the value, then checks the arity', () => {
    expect(() => evaluate('value.length()', '[1]'))
      .toThrow('In step `.length()`: Cannot call `.length()` on a value of type `array`.');
    expect(() => evaluate('value.hashUsing', '[1]'))
      .toThrow('In step `.hashUsing`: Cannot get `.hashUsing` of a value of type `array`.');
    expect(() => evaluate('value.bogus()', '1'))
      .toThrow('In step `.bogus()`: Cannot call `.bogus()` on a value of type `int`.');
    expect(() => evaluate('value.hashUsing()', '[1]'))
      .toThrow('Method `.hashUsing()` takes 1 argument; got 0.');
    expect(() => evaluate('value.hashUsing(@a, @b, @c)', '[1]'))
      .toThrow('Method `.hashUsing()` takes 1 argument; got 3.');
    expect(() => evaluate('value.hashUsing(@a)', '[1]'))
      .toThrow(FabrivalRuntimeError);
  });

  test('the step text is the whole call as written', () => {
    expect(() => evaluate('value . hashUsing ( 1 )', 'null'))
      .toThrow('In step `. hashUsing ( 1 )`: Argument 1 of `.hashUsing()` must be a value of type `symbol`; got `int`.');
  });
});

describe('`.hash`', () => {
  const withDefault = (expr, text, defaultHashAlgorithm) =>
    Expression.parse(expr).evaluate(env(text), { defaultHashAlgorithm });

  test('is `.hashUsing()` with the default algorithm', () => {
    const value = Fval1Parser.parseOne('{ a: [1, "two"] }');
    const want  = value.hashUsing('fid1');

    expect(withDefault('value.hash', '{ a: [1, "two"] }', 'fid1').equals(want))
      .toBe(true);
    expect(withDefault('value["a"][0].hash.tag', '{ a: [1] }', 'fid1').string)
      .toBe('fid1');
    expect(withDefault('value.hash.hash', '1', 'fid1')
      .equals(Fval1Parser.parseOne('1').hashUsing('fid1').hashUsing('fid1'))).toBe(true);
  });

  test('uses the Flan default when the caller names none', () => {
    const noDefaults = [undefined, null, {}, { defaultHashAlgorithm: null }];
    const value      = Fval1Parser.parseOne('[1]');
    const want       = value.hashUsing(BaseFabricValue.DEFAULT_HASH_ALGORITHM);

    expect(BaseFabricValue.DEFAULT_HASH_ALGORITHM).toBe('fid1');

    for (const options of noDefaults) {
      expect(Expression.parse('value.hash')
        .evaluate(Environment.EMPTY.with('value', value), options)
        .equals(want)).toBe(true);
    }
    expect(withDefault('value[0].hash', '[1]', null)
      .equals(Fval1Parser.parseOne('1').hashUsing('fid1'))).toBe(true);
    expect(() => withDefault('value.hash()', '[1]', 'fid1'))
      .toThrow('In step `.hash()`: Cannot call `.hash()` on a value of type `array`.');
  });

  test('throws an argument error for an unknown default algorithm', () => {
    expect(() => withDefault('value.hash', '1', 'md5'))
      .toThrow(FabrivalArgumentError);
    expect(() => withDefault('value.hash', '1', 'md5'))
      .toThrow('Unknown hash algorithm: `md5`.');
    expect(() => withDefault('value.type', '1', 'md5'))
      .toThrow(FabrivalArgumentError);
    expect(() => withDefault('value.hash', '1', 1))
      .toThrow(FabrivalArgumentError);
  });
});
