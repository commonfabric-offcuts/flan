import { FabricArray, FabricInt } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';
import { Construction, FlanAst, Holes, Literal } from '@this/flan-ast';
import { Environment } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { HolesExec } from '#p/HolesExec';
import { Translator } from '#p/Translator';

/**
 * Evaluates a run of holes' count, as its construction does, its count
 * inheriting the path of the run's span.
 *
 * @param {Holes} holes The run of holes.
 * @param {Environment} env The environment.
 * @returns {bigint} The count.
 */
const countOf = (holes, env) =>
  new HolesExec(Translator.translateExpression(
    holes.count, holes.span?.path ?? null), holes.span).countIn(env);

/**
 * Parses the text of an array construction.
 *
 * @param {string} text The text.
 * @param {?string} [path] The path, or `null` for none.
 * @returns {Construction} The construction.
 */
const constructionOf = (text, path = null) =>
  /** @type {Construction} */ (FlanParser.parseExpression(text, path));

describe('Holes', () => {
  test('checks its arguments', () => {
    const count = FlanParser.parseExpression('n');

    // @ts-expect-error: a number for a span, on purpose
    expect(() => new Holes(count, 7)).toThrow(FabrivalArgumentError);
    // @ts-expect-error: a `FabricInt` for an expression node, on purpose
    expect(() => new Holes(new FabricInt(1n))).toThrow(FabrivalArgumentError);

    const holes = Holes.of(count);

    expect(holes.kind).toBe('holes');
    expect(holes.count).toBe(count);
    expect(holes.span).toBe(null);
    expect(Object.isFrozen(holes)).toBe(true);
  });

  test('is each run of holes in an array construction', () => {
    const parts = constructionOf('[(x), void * 2, void * (n), void]').parts;

    expect(parts.map((part) => part.kind))
      .toStrictEqual(['varRef', 'holes', 'holes', 'holes']);
    expect(/** @type {Literal} */ (parts[1].count).value
      .equals(new FabricInt(2n))).toBe(true);
    expect(parts[2].count.kind).toBe('varRef');
    expect(/** @type {Literal} */ (parts[3].count).value
      .equals(new FabricInt(1n))).toBe(true);
  });

  test('a computed run\'s span is its text from its `void`', () => {
    const parts = constructionOf('[(x), void * (n)]', 'p').parts;

    expect(parts[1].span).toStrictEqual({ start: 6, length: 10 });
  });

  test('evaluates its count, which must be a positive `int`', () => {
    const env   = Environment.EMPTY
      .with('n', new FabricInt(3n))
      .with('z', new FabricInt(0n))
      .with('s',
        /** @type {Literal} */ (FlanParser.parseExpression('"x"')).value);
    const holes = (text) => Holes.of(FlanParser.parseExpression(text, 'p'));

    expect(countOf(holes('n'), env)).toBe(3n);
    expect(() => countOf(holes('z'), env))
      .toThrow('p@0+1: Hole count must be a positive integer.');
    expect(() => countOf(holes('s'), env))
      .toThrow('p@0+1: Hole count must be a value of type `int`; got `string`.');
  });

  test('gives an error its span only if the error has none', () => {
    const span    = { path: 'q', start: 1, length: 6 };
    const spanned = FlanParser.parseExpression('[1][5]', 'p');
    const plain   = FlanAst.withoutSpans(FlanParser.parseExpression('[1][5]'));
    const env     = Environment.EMPTY;

    expect(() => countOf(Holes.of(spanned, span), env))
      .toThrow('p@0+6: Index 5 out of range (length 1).');
    expect(() => countOf(Holes.of(plain, span), env))
      .toThrow(/^q@1\+6: Index 5 out of range/);
  });

  test('gives its path to the spans inside it which have none', () => {
    const span     = { path: 'q', start: 1, length: 6 };
    const pathless = FlanParser.parseExpression('[1][5]');

    expect(pathless.span).toStrictEqual({ start: 0, length: 6 });
    expect(() => countOf(Holes.of(pathless, span), Environment.EMPTY))
      .toThrow(/^q@0\+6: Index 5 out of range/);
  });

  test('adds its holes to the array being built', () => {
    const env    = Environment.EMPTY.with('n', new FabricInt(2n));
    const result = /** @type {FabricArray} */ (
      Translator.translateExpression(constructionOf('[1, void * (n), (n)]'))
        .evaluateElseNull(env));

    expect(result.length).toBe(4);
    expect(result.size).toBe(2);
  });
});
