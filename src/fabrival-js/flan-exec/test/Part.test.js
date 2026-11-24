import { FabricInt } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';
import { Part } from '@this/flan-ast';
import { Environment } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { PartExec } from '#p/PartExec';
import { Translator } from '#p/Translator';

/**
 * Evaluates a part, as its construction or access does.
 *
 * @param {Part} part The part.
 * @param {Environment} env The environment.
 * @returns {*} The value.
 */
const evaluatePart = (part, env) =>
  new PartExec(part, Translator.translateExpression(part.expression))
    .evaluate(env);

describe('Part', () => {
  test('checks its arguments', () => {
    const expression = FlanParser.parseExpression('1');

    expect(() => new Part('bogus', expression))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: a string for a span, on purpose
    expect(() => new Part('element', expression, 'p:0'))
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
    const plain   = FlanParser.parseExpression('[1][5]');
    const env     = Environment.EMPTY;

    expect(() => evaluatePart(new Part('callArgument', spanned, span), env))
      .toThrow('p@3: Index 5 '
        + 'out of range (length 1).');
    expect(new Part('callArgument', plain, span).span).toStrictEqual(span);
    expect(() => evaluatePart(new Part('callArgument', plain, span), env))
      .toThrow(/^q@1: Index 5 out of range/);
  });
});
