import { BaseFabricValue } from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError, FabrivalSyntaxError } from '@this/error';
import { Expression } from '@this/expression';
import { Fid1 } from '@this/hash-fid1';
import { ValueParser } from '@this/parser';

const evaluate = (expr, text) =>
  Expression.parse(expr).evaluate(ValueParser.parseOne(text));

beforeAll(() => {
  BaseFabricValue.registerHashAlgorithm(Fid1);
});

describe('parse()', () => {
  test('accepts whitespace between tokens', () => {
    expect(Expression.parse(' value [ 1 ] . length ').stepCount).toBe(2);
  });

  test.each([
    [''],
    ['x'],
    [';'],
    ['fval1: 1'],
    ['[value]'],
    ['value.'],
    ['value['],
    ['value[1.5]'],
    ['value[a]'],
    ['value.1'],
    ['value 1'],
    ['values'],
    ['value.1abc'],
    ['value[1 2]']
  ])('rejects %s', (text) => {
    expect(() => Expression.parse(text)).toThrow(FabrivalSyntaxError);
  });

  test.each`
    text          | message
    ${''}         | ${'1:1: Expected `value` or a literal.'}
    ${'x'}        | ${'1:1: Unexpected word: `x`.'}
    ${';'}        | ${'1:1: Unexpected token `;`; expected `value` or a literal.'}
    ${'fval1: 1'} | ${'1:1: Format prefix `fval1:` is not allowed in an expression.'}
    ${'fval1:1'}  | ${'1:1: Format prefix `fval1:` is not allowed in an expression.'}
    ${'fval2: 1'} | ${'1:1: Format prefix `fval2:` is not allowed in an expression.'}
    ${'[value]'}  | ${'1:2: Unexpected word: `value`.'}
    ${'1.type'}   | ${'1:1: Invalid number: `1.type`.'}
    ${'[1,'}      | ${'1:4: Expected a value.'}
    ${'value.'}   | ${'1:7: Expected an identifier.'}
    ${'value.1'}  | ${'1:6: Unexpected token `.1`; expected `[`, `.`, or end of expression.'}
    ${'value[a]'} | ${'1:7: Unexpected token `a`; expected a string or integer key.'}
    ${'value['}   | ${'1:7: Expected a string or integer key.'}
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
    expect(list[0].evaluate(ValueParser.parseOne('{ "a;b": 5 }')).value)
      .toBe(5n);
  });

  test('rejects an empty list or an empty element, with a location', () => {
    expect(() => Expression.parseList(''))
      .toThrow('1:1: Expected `value` or a literal.');
    expect(() => Expression.parseList(';value'))
      .toThrow('1:1: Unexpected token `;`; expected `value` or a literal.');
    expect(() => Expression.parseList('value;;value'))
      .toThrow('1:7: Unexpected token `;`; expected `value` or a literal.');
    expect(() => Expression.parseList('value;;'))
      .toThrow('1:7: Unexpected token `;`; expected `value` or a literal.');
    expect(() => Expression.parseList('value.type; value['))
      .toThrow('1:19: Expected a string or integer key.');
    expect(() => Expression.parseList('value value'))
      .toThrow('Unexpected token `value`; expected `[`, `.`, `;`, or end of expression.');
  });

  test('`parse()` still takes exactly one expression', () => {
    expect(() => Expression.parse('value; value'))
      .toThrow('Unexpected token `;`; expected `[`, `.`, or end of expression.');
  });
});

describe('literal bases', () => {
  test.each`
    text                               | typeName       | steps
    ${'1'}                             | ${'integer'}   | ${0}
    ${'-42'}                           | ${'integer'}   | ${0}
    ${'1.5'}                           | ${'float'}     | ${0}
    ${'"abc"'}                         | ${'string'}    | ${0}
    ${'true'}                          | ${'boolean'}   | ${0}
    ${'null'}                          | ${'null'}      | ${0}
    ${'undefined'}                     | ${'undefined'} | ${0}
    ${'@sym'}                          | ${'symbol'}    | ${0}
    ${'[1, 2]'}                        | ${'array'}     | ${0}
    ${'{ a: 1 }'}                      | ${'record'}    | ${0}
    ${'[: T@1: 2 :]'}                  | ${'instance'}  | ${0}
    ${'[: /epochDay: 7 :]'}             | ${'epochDay'}  | ${0}
    ${'[# 0x 0102 #]'}                 | ${'bytes'}     | ${0}
    ${'[# x: AAEC #]'}                 | ${'hash'}      | ${0}
    ${'[1, 2].length'}                 | ${'integer'}   | ${1}
    ${'"漢字".displayWidth'}            | ${'integer'}   | ${1}
    ${'{ a: [1] }["a"][0]'}            | ${'integer'}   | ${2}
    ${'[: T@1: { x: 2 } :].payload["x"]'} | ${'integer'} | ${2}
    ${'[# 0x 0102 #].hash'}            | ${'hash'}      | ${1}
    ${'[1].hashUsing("fid1")'}         | ${'hash'}      | ${1}
    ${'1 .type'}                       | ${'string'}    | ${1}
    ${'1. .type'}                      | ${'string'}    | ${1}
    ${' /* c */ [ 1 /* d */ ] .length '} | ${'integer'} | ${1}
  `('parses $text as a literal base with $steps step(s)', ({ text, typeName, steps }) => {
    const expression = Expression.parse(text);

    expect(expression.base).not.toBeNull();
    expect(expression.stepCount).toBe(steps);
    expect(expression.evaluate(ValueParser.parseOne('"ignored"')).typeName)
      .toBe(typeName);
  });

  test.each`
    text                         | steps | result
    ${'(1).type'}                | ${1}  | ${'"integer"'}
    ${'(-42).type'}              | ${1}  | ${'"integer"'}
    ${'(1.5).type'}              | ${1}  | ${'"float"'}
    ${'((1)).type'}              | ${1}  | ${'"integer"'}
    ${'(((1))).type'}            | ${1}  | ${'"integer"'}
    ${'(1)'}                     | ${0}  | ${'1'}
    ${'( 1 )'}                   | ${0}  | ${'1'}
    ${'( /* c */ 1 /* d */ )'}   | ${0}  | ${'1'}
    ${'(value["a"]).length'}     | ${1}  | ${'2'}
    ${'((value)["a"])[1]'}       | ${1}  | ${'2'}
    ${'(value["a"][0]).type'}    | ${1}  | ${'"integer"'}
    ${'([1, 2].length).type'}    | ${1}  | ${'"integer"'}
    ${'(value).type'}            | ${1}  | ${'"record"'}
    ${'("x".displayWidth)'}      | ${0}  | ${'1'}
  `('parses $text as a parenthesized base with $steps step(s) after it',
    ({ text, steps, result }) => {
      const expression = Expression.parse(text);

      expect(expression.base).toBeInstanceOf(Expression);
      expect(expression.stepCount).toBe(steps);
      expect(expression.evaluate(ValueParser.parseOne('{ a: [1, 2] }'))
        .equals(ValueParser.parseOne(result))).toBe(true);
    });

  test.each`
    text          | message
    ${'()'}       | ${'1:2: Unexpected token `)`; expected `value` or a literal.'}
    ${'(1; 2)'}   | ${'1:3: Unexpected token `;`; expected `[`, `.`, or `)`.'}
    ${'(1'}       | ${'1:3: Expected `[`, `.`, or `)`.'}
    ${'1)'}       | ${'1:2: Unexpected token `)`; expected `[`, `.`, or end of expression.'}
    ${'('}        | ${'1:2: Expected `value` or a literal.'}
    ${'(1).'}     | ${'1:5: Expected an identifier.'}
    ${'((1)'}     | ${'1:5: Expected `[`, `.`, or `)`.'}
    ${'(1))'}     | ${'1:4: Unexpected token `)`; expected `[`, `.`, or end of expression.'}
  `('rejects $text with $message', ({ text, message }) => {
    expect(() => Expression.parse(text)).toThrow(FabrivalSyntaxError);
    expect(() => Expression.parse(text)).toThrow(message);
  });

  test('a parenthesized `value` is a reference; a literal is not', () => {
    expect(Expression.parse('(value).type').referencesValue).toBe(true);
    expect(Expression.parse('((value["a"]))').referencesValue).toBe(true);
    expect(Expression.parse('(1).type').referencesValue).toBe(false);
    expect(Expression.parse('value').referencesValue).toBe(true);
    expect(Expression.parse('[1]').referencesValue).toBe(false);
    expect(Expression.parse('((1))').evaluate(null).value).toBe(1n);
    expect(() => Expression.parse('(value)').evaluate(null))
      .toThrow(FabrivalArgumentError);
  });

  test('reports a runtime error inside parentheses once, naming its step', () => {
    expect(() => evaluate('(value[5])[0]', '[1]'))
      .toThrow('In step `[5]`: Index 5 out of range (length 1).');
    expect(() => evaluate('(value)[5]', '[1]'))
      .toThrow('In step `[5]`: Index 5 out of range (length 1).');
    expect(() => evaluate('("x".displayWidth)[0]', '[1]'))
      .toThrow('In step `[0]`: Cannot index a value of type `integer`.');
  });

  test('`value` is the reference, with a `null` base', () => {
    expect(Expression.parse('value').base).toBeNull();
    expect(Expression.parse('value.type').base).toBeNull();
  });

  test('evaluates from the literal, ignoring the given value', () => {
    expect(evaluate('[10, 20][1]', '[1, 2]').value).toBe(20n);
    expect(evaluate('{ a: 1 }["a"]', '"x"').value).toBe(1n);
    expect(Expression.parse('"abc"').base.equals(ValueParser.parseOne('"abc"')))
      .toBe(true);
  });

  test('may be evaluated with no value, but a given one is still checked', () => {
    expect(Expression.parse('[1].length').evaluate(null).value).toBe(1n);
    expect(() => Expression.parse('[1]').evaluate(1n))
      .toThrow(FabrivalArgumentError);
    expect(() => Expression.parse('value').evaluate(null))
      .toThrow(FabrivalArgumentError);
  });

  test('reports a runtime error in a step on a literal as usual', () => {
    expect(() => evaluate('[1][5]', '1'))
      .toThrow('In step `[5]`: ');
    expect(() => evaluate('1[0]', '1'))
      .toThrow('In step `[0]`: Cannot index a value of type `integer`.');
  });

  test('lists mix literals and `value`', () => {
    const list = Expression.parseList('"a;b".length; value');

    expect(list.length).toBe(2);
    expect(list[0].base).not.toBeNull();
    expect(list[1].base).toBeNull();
  });
});

describe('evaluate()', () => {
  test('applies steps left to right', () => {
    expect(evaluate('value[1]["x"][2]', '[null, { x: [0, 10, 20] }]').value).toBe(20n);
  });

  test('yields ordinary values from getters', () => {
    expect(evaluate('value.tag.type', '[: Abc: 1 :]').value).toBe('string');
    expect(evaluate('value.bytes.length', '[# x: AAEC #]').value).toBe(3n);
    expect(evaluate('value.string', '@florp').value).toBe('florp');
    expect(evaluate('value.type.type.type', '1').value).toBe('string');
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

  test('rejects a non-value', () => {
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
    expect(Expression.parse('value.hashUsing("fid1")').stepCount).toBe(1);
    expect(Expression.parse('value . hashUsing ( "fid1" )').stepCount).toBe(1);
    expect(Expression.parse('value.f()').stepCount).toBe(1);
    expect(Expression.parse('value.f(1, "a", [1, { b: 2 }], @s)').stepCount)
      .toBe(1);
    expect(Expression.parse('value.f([: T: 1 :]).g["x"].h(1)').stepCount)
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
    const hash = evaluate('value.hashUsing("fid1")', '[1]');

    expect(hash.typeName).toBe('hash');
    expect(hash.tag).toBe('fid1');
    expect(hash.equals(Fid1.hash(ValueParser.parseOne('[1]')))).toBe(true);
    expect(evaluate('value.hashUsing("fid1").tag', '[1]').value).toBe('fid1');
    expect(() => evaluate('value.hashUsing("sha256")', '1'))
      .toThrow('In step `.hashUsing("sha256")`: Unknown hash algorithm: `sha256`.');
    expect(() => evaluate('value.hashUsing(1)', '"x"'))
      .toThrow('Argument 1 of `.hashUsing()` must be a value of type `string`; got `integer`.');
  });

  test('checks names and arity before the value is involved', () => {
    expect(() => evaluate('value.length()', '[1]'))
      .toThrow('In step `.length()`: Unknown method `.length()`.');
    expect(() => evaluate('value.hashUsing', '[1]'))
      .toThrow('In step `.hashUsing`: Unknown getter `.hashUsing`.');
    expect(() => evaluate('value.hashUsing()', '[1]'))
      .toThrow('Method `.hashUsing()` takes 1 argument; got 0.');
    expect(() => evaluate('value.hashUsing("a", "b", "c")', '[1]'))
      .toThrow('Method `.hashUsing()` takes 1 argument; got 3.');
    expect(() => evaluate('value.hashUsing("a")', '[1]'))
      .toThrow(FabrivalRuntimeError);
  });

  test('the step text is the whole call as written', () => {
    expect(() => evaluate('value . hashUsing ( 1 )', 'null'))
      .toThrow('In step `. hashUsing ( 1 )`: Argument 1 of `.hashUsing()` must be a value of type `string`; got `integer`.');
  });
});

describe('`.hash`', () => {
  const withDefault = (expr, text, defaultHashAlgorithm) =>
    Expression.parse(expr)
      .evaluate(ValueParser.parseOne(text), { defaultHashAlgorithm });

  test('is `.hashUsing()` with the default algorithm', () => {
    const value = ValueParser.parseOne('{ a: [1, "two"] }');
    const want  = value.hashUsing('fid1');

    expect(withDefault('value.hash', '{ a: [1, "two"] }', 'fid1').equals(want))
      .toBe(true);
    expect(withDefault('value["a"][0].hash.tag', '{ a: [1] }', 'fid1').value)
      .toBe('fid1');
    expect(withDefault('value.hash.hash', '1', 'fid1')
      .equals(ValueParser.parseOne('1').hashUsing('fid1').hashUsing('fid1'))).toBe(true);
  });

  test('uses the language default when the caller names none', () => {
    const noDefaults = [undefined, null, {}, { defaultHashAlgorithm: null }];
    const value      = ValueParser.parseOne('[1]');
    const want       = value.hashUsing(BaseFabricValue.DEFAULT_HASH_ALGORITHM);

    expect(BaseFabricValue.DEFAULT_HASH_ALGORITHM).toBe('fid1');

    for (const options of noDefaults) {
      expect(Expression.parse('value.hash').evaluate(value, options)
        .equals(want)).toBe(true);
    }
    expect(withDefault('value[0].hash', '[1]', null)
      .equals(ValueParser.parseOne('1').hashUsing('fid1'))).toBe(true);
    expect(() => withDefault('value.hash()', '[1]', 'fid1'))
      .toThrow('In step `.hash()`: Unknown method `.hash()`.');
  });

  test('rejects an unknown default algorithm as a caller error', () => {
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
