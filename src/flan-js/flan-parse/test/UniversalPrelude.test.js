import { FlanSyntaxError } from '@this/error';
import { Import } from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';

/**
 * Gets the names a program's imports bind, by source, in order.
 *
 * @param {import('@this/flan-ast').Program} program The program.
 * @returns {Array<[string, Array<string>]>} The sources and names.
 */
const bindingsOf = (program) =>
  program.imports.map((i) => [i.source, i.bindings.map((b) => b.name)]);

describe.each`
  label                     | parse
  ${'parseProgram'}         | ${(text) => FlanParser.parseProgram(text)}
  ${'parseEvalProgram'}     | ${(text) => FlanParser.parseEvalProgram(text)}
  ${'parseTopLevelProgram'} | ${(text) => FlanParser.parseTopLevelProgram(text)}
`('the universal prelude in `$label()`', ({ parse }) => {
  test('imports the names the program uses, first, without a span', () => {
    const program = parse('import { Breaker } from core:base\n'
      + 'Breaker; String; Int; String');
    const [first] = program.imports;

    expect(bindingsOf(program)).toStrictEqual([
      ['core:base', ['Int', 'String']],
      ['core:base', ['Breaker']]
    ]);
    expect(first).toBeInstanceOf(Import);
    expect(first.span).toBeNull();
  });

  test('imports nothing when the program uses none of its names', () => {
    expect(parse('1').imports).toStrictEqual([]);
  });

  test.each`
    text
    ${'const String = 1; 2'}
    ${'fn Error() => 1; 2'}
    ${'import { Int } from core:base; 2'}
    ${'import { Breaker: Value } from core:base; 2'}
  `('makes `$text` a declaration twice', ({ text }) => {
    expect(() => parse(text)).toThrow(FlanSyntaxError);
    expect(() => parse(text)).toThrow(/Cannot declare `[A-Za-z]+` twice\./);
  });

  test('lets a scope inside the program\'s bind one of its names', () => {
    const program = parse('fn f(Int) => Int; f(1)');

    expect(program.imports).toStrictEqual([]);
  });

  test('lets an import bind one of its classes under another name', () => {
    const program = parse('import { Int: I } from core:base; I');

    expect(bindingsOf(program)).toStrictEqual([['core:base', ['I']]]);
  });
});

describe('the universal prelude and other parses', () => {
  test('is not a block\'s or an expression\'s', () => {
    expect(() => FlanParser.parseBlock('const String = 1; => String'))
      .not.toThrow();
    expect(() => FlanParser.parseExpression('String')).not.toThrow();
  });
});
