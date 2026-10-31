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
    ${''}         | ${'1:1: Expected `value`.'}
    ${'x'}        | ${'1:1: Unexpected token `x`; expected `value`.'}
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
      .toThrow('1:1: Expected `value`.');
    expect(() => Expression.parseList(';value'))
      .toThrow('1:1: Unexpected token `;`; expected `value`.');
    expect(() => Expression.parseList('value;;value'))
      .toThrow('1:7: Unexpected token `;`; expected `value`.');
    expect(() => Expression.parseList('value;;'))
      .toThrow('1:7: Unexpected token `;`; expected `value`.');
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

describe('evaluate()', () => {
  test('applies steps left to right', () => {
    expect(evaluate('value[1]["x"][2]', '[null, { x: [0, 10, 20] }]').value).toBe(20n);
  });

  test('yields ordinary values from getters', () => {
    expect(evaluate('value.tag.type', '(: Abc: 1 :)').value).toBe('string');
    expect(evaluate('value.bytes.length', '(# x: AAEC #)').value).toBe(3n);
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
    expect(Expression.parse('value.f((: T: 1 :)).g["x"].h(1)').stepCount)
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
