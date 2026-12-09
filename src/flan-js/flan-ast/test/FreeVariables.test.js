import { FlanArgError } from '@this/error';
import { FlanParser } from '@this/flan-parse';

import { FreeVariables } from '#x/FreeVariables';

describe('of()', () => {
  test('gives each name once, in order of first appearance', () => {
    const program = FlanParser.parseTopLevelProgram('b; a.x(b, [c]); a', 'test');

    expect(FreeVariables.of(program)).toStrictEqual(['b', 'a', 'c']);
  });

  test('leaves out a name declared before the statement that uses it', () => {
    const program = FlanParser.parseTopLevelProgram('const a = b; a; c', 'test');

    expect(FreeVariables.of(program)).toStrictEqual(['b', 'c']);
  });

  test('leaves out a class\'s own names, class-side references included', () => {
    const program = FlanParser.parseTopLevelProgram(
      'class P { static const k = 1; const x = class.k; public m() => [x, a] }',
      'test');

    expect(FreeVariables.of(program)).toStrictEqual(['a']);
  });

  test('gives a frozen empty list for a node with no variables', () => {
    const result = FreeVariables.of(FlanParser.parseExpression('[1, 2]'));

    expect(result).toStrictEqual([]);
    expect(Object.isFrozen(result)).toBe(true);
  });

  test('rejects what is not a node', () => {
    // @ts-expect-error: a string for a node, on purpose
    expect(() => FreeVariables.of('x')).toThrow(FlanArgError);
  });
});

describe('occurrencesOf()', () => {
  test('gives the first occurrence of each, in the order `of()` gives names', () => {
    const program = FlanParser.parseTopLevelProgram('b; a.x(b, [c]); a', 'test');
    const result  = FreeVariables.occurrencesOf(program);

    expect(result.map((v) => v.name)).toStrictEqual(FreeVariables.of(program));
    expect(result.map((v) => v.span?.start)).toStrictEqual([0, 3, 11]);
    expect(Object.isFrozen(result)).toBe(true);
  });

  test('locates a name used before a later declaration at its first use', () => {
    const program = FlanParser.parseTopLevelProgram('const a = 1; b; const b = 2; b', 'test');
    const [first] = FreeVariables.occurrencesOf(program);

    expect(first.name).toBe('b');
    expect(first.span?.start).toBe(13);
  });

  test('gives variables a span with no path when the parse had none', () => {
    const result =
      FreeVariables.occurrencesOf(FlanParser.parseExpression('[1, x]'));

    expect(result.map((v) => v.name)).toStrictEqual(['x']);
    expect(result[0].span).toStrictEqual({ start: 4, length: 1 });
  });

  test('gives a frozen empty list for a node with no variables', () => {
    const result =
      FreeVariables.occurrencesOf(FlanParser.parseExpression('[1, 2]'));

    expect(result).toStrictEqual([]);
    expect(Object.isFrozen(result)).toBe(true);
  });

  test('rejects what is not a node', () => {
    // @ts-expect-error: `null` for a node, on purpose
    expect(() => FreeVariables.occurrencesOf(null))
      .toThrow(FlanArgError);
  });
});

describe('namesUsedIn()', () => {
  test('gives free and declared names alike, in nested functions too', () => {
    const program = FlanParser.parseTopLevelProgram(
      'const a = 1; fn f(p) { let q = p; q = r; => #ident("s t") }; '
        + 'try { 1 } catch (e) { 2 }',
      'test');

    const names   = FreeVariables.namesUsedIn(program);

    // The names the parser writes in for its own desugarings are among them
    // too; these are the text's.
    for (const name of ['a', 'e', 'f', 'p', 'q', 'r', 's t']) {
      expect(names.has(name)).toBe(true);
    }
  });

  test('gives a class\'s name and its members\' names', () => {
    const program = FlanParser.parseTopLevelProgram(
      'class P { const x; static const k = 1; constructor(x) {} }', 'test');
    const names   = FreeVariables.namesUsedIn(program);

    for (const name of ['P', 'x', 'k', 'Object']) {
      expect(names.has(name)).toBe(true);
    }
  });
});
