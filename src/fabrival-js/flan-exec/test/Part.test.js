import { FabricInt } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';
import { FlanAst, Part } from '@this/flan-ast';
import { Environment } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { PartExec } from '#p/PartExec';
import { Translator } from '#p/Translator';

/**
 * Evaluates a part, as its construction or access does, its expression
 * inheriting the path of the part's span.
 *
 * @param {Part} part The part.
 * @param {Environment} env The environment.
 * @returns {*} The value.
 */
const evaluatePart = (part, env) =>
  new PartExec(part, Translator.translateExpression(
    part.expression, part.span?.path ?? null)).evaluate(env);

describe('Part', () => {
  test('checks its arguments', () => {
    const expression = FlanParser.parseExpression('1');

    expect(() => new Part('bogus', expression))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: a number for a span, on purpose
    expect(() => new Part('element', expression, 7))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: a `FabricInt` for an `Expression`, on purpose
    expect(() => new Part('element', new FabricInt(1n)))
      .toThrow(FabrivalArgumentError);

    const part = new Part('element', expression);

    expect(part.position).toBe('element');
    expect(part.span).toBe(null);
    expect(part.expression).toBe(expression);
  });

  test('gives an error its span only if the error has none', () => {
    const span    = { path: 'q', start: 1, length: 6 };
    const spanned = FlanParser.parseExpression('[1][5]', 'p');
    const plain   = FlanAst.withoutSpans(FlanParser.parseExpression('[1][5]'));
    const env     = Environment.EMPTY;

    expect(() => evaluatePart(new Part('callArgument', spanned, span), env))
      .toThrow('p@3: Index 5 '
        + 'out of range (length 1).');
    expect(new Part('callArgument', plain, span).span).toStrictEqual(span);
    expect(() => evaluatePart(new Part('callArgument', plain, span), env))
      .toThrow(/^q@1: Index 5 out of range/);
  });

  test('gives its path to the spans inside it which have none', () => {
    const span     = { path: 'q', start: 1, length: 6 };
    const pathless = FlanParser.parseExpression('[1][5]');
    const env      = Environment.EMPTY;

    expect(pathless.span).toStrictEqual({ start: 0, length: 6 });
    expect(() => evaluatePart(new Part('callArgument', pathless, span), env))
      .toThrow(/^q@3: Index 5 out of range/);
  });
});
