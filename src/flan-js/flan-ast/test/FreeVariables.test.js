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
      'unused class P { static const k = 1; const x = class.k; '
      + 'public m() => [x, a] }',
      'test');

    expect(FreeVariables.of(program)).toStrictEqual(['a']);
  });

  test('leaves out a function\'s own name, if it has one', () => {
    expect(FreeVariables.of(FlanParser.parseExpression(
      '(fn f() => [f, g])'))).toStrictEqual(['g']);
    expect(FreeVariables.of(FlanParser.parseExpression(
      '(fn () => [#ident("(anonymous)"), g])')))
      .toStrictEqual(['(anonymous)', 'g']);
  });

  test('leaves out a class\'s own name, if it has one', () => {
    expect(FreeVariables.of(FlanParser.parseExpression(
      '(class P { public m() => [P, g] })'))).toStrictEqual(['Object', 'g']);
    expect(FreeVariables.of(FlanParser.parseExpression(
      '(class { public m() => [#ident("(anonymous)"), g] })')))
      .toStrictEqual(['Object', '(anonymous)', 'g']);
  });

  test('gives a name a class\'s member uses as its own, which it binds not', () => {
    expect(FreeVariables.of(FlanParser.parseExpression(
      '(class P { public m() => m })'))).toStrictEqual(['Object', 'm']);
  });

  test('gives a frozen empty list for a node with no variables', () => {
    const result = FreeVariables.of(FlanParser.parseExpression('[1, 2]'));

    expect(result).toStrictEqual([]);
    expect(Object.isFrozen(result)).toBe(true);
  });

  test('throws for what is not a node', () => {
    // @ts-expect-error: a string for a node, on purpose
    expect(() => FreeVariables.of('x')).toThrow(FlanArgError);
  });
});

describe('occurrencesOf()', () => {
  test('gives the first occurrence of each, in the order `of()` gives names', () => {
    const program = FlanParser.parseTopLevelProgram('b; a.x(b, [c]); a', 'test');
    const result  = FreeVariables.occurrencesOf(program);

    expect(result.map((v) => v.id)).toStrictEqual(FreeVariables.of(program));
    expect(result.map((v) => v.span?.start)).toStrictEqual([0, 3, 11]);
    expect(Object.isFrozen(result)).toBe(true);
  });

  test('locates a name used before a later declaration at its first use', () => {
    const program = FlanParser.parseTopLevelProgram('const a = 1; b; const b = a; b', 'test');
    const [first] = FreeVariables.occurrencesOf(program);

    expect(first.id).toBe('b');
    expect(first.span?.start).toBe(13);
  });

  test('gives variables a span with no path when the parse had none', () => {
    const result =
      FreeVariables.occurrencesOf(FlanParser.parseExpression('[1, x]'));

    expect(result.map((v) => v.id)).toStrictEqual(['x']);
    expect(result[0].span).toStrictEqual({ start: 4, length: 1 });
  });

  test('gives a frozen empty list for a node with no variables', () => {
    const result =
      FreeVariables.occurrencesOf(FlanParser.parseExpression('[1, 2]'));

    expect(result).toStrictEqual([]);
    expect(Object.isFrozen(result)).toBe(true);
  });

  test('throws for what is not a node', () => {
    // @ts-expect-error: `null` for a node, on purpose
    expect(() => FreeVariables.occurrencesOf(null))
      .toThrow(FlanArgError);
  });
});

describe('usesOf()', () => {
  test('gives the names which `of()` gives', () => {
    const program = FlanParser.parseTopLevelProgram('b; a.x(b, [c]); a', 'test');

    expect(FreeVariables.usesOf(program)).toStrictEqual(
      { names: FreeVariables.of(program), usesClass: false, usesSuper: false });
  });

  test('tells a use of `super` from the variable of that name', () => {
    const node = /** @type {*} */ (FlanParser.parseExpression(
      'class { public m() => super.x; public n() => #ident("super") }'));

    expect(node.instanceMethods.map(FreeVariables.usesOf)).toStrictEqual([
      { names: [], usesClass: false, usesSuper: true },
      { names: ['super'], usesClass: false, usesSuper: false }
    ]);
    expect(FreeVariables.usesOf(node)).toStrictEqual(
      { names: ['Object', 'super'], usesClass: false, usesSuper: false });
  });

  test('tells a use of `class` from the variable of that name', () => {
    const node = /** @type {*} */ (FlanParser.parseExpression(
      'class { public m() => class.x; public n() => #ident("class") }'));

    expect(node.instanceMethods.map(FreeVariables.usesOf)).toStrictEqual([
      { names: [], usesClass: true, usesSuper: false },
      { names: ['class'], usesClass: false, usesSuper: false }
    ]);
    expect(FreeVariables.usesOf(node).usesClass).toBe(false);
  });
});
