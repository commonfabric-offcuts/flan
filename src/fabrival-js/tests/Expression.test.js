import { FabrivalArgumentError, FabrivalRuntimeError, FabrivalSyntaxError } from '#x/error';
import { Expression } from '#x/expression';
import { ValueParser } from '#x/parser';


const evaluate = (expr, text) => Expression.parse(expr).evaluate(ValueParser.parseOne(text));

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
    ['values']
  ])('rejects %s', (text) => {
    expect(() => Expression.parse(text)).toThrow(FabrivalSyntaxError);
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
  });

  test('names the failing step in the error', () => {
    expect(() => evaluate('value[0].florp', '[1]')).toThrow(/In step `\.florp`/);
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
