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

    expect(() => new Part('bogus', '(1)', expression))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: a number for a string, on purpose
    expect(() => new Part('element', 1, expression))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: a `FabricInt` for an `Expression`, on purpose
    expect(() => new Part('element', '(1)', new FabricInt(1n)))
      .toThrow(FabrivalArgumentError);

    const part = new Part('element', '(1)', expression);

    expect(part.position).toBe('element');
    expect(part.text).toBe('(1)');
    expect(part.expression).toBe(expression);
  });

  test('wraps an error from its expression only if it has its text', () => {
    const failing = FlanParser.parseExpression('[1][5]');
    const env     = Environment.EMPTY;

    expect(() => evaluatePart(new Part('callArgument', '[1][5]', failing), env))
      .toThrow('In call argument `[1][5]`: In bracket form `[5]`: Index 5 '
        + 'out of range (length 1).');
    expect(new Part('callArgument', null, failing).text).toBeNull();
    expect(() => evaluatePart(new Part('callArgument', null, failing), env))
      .toThrow(/^In bracket form `\[5\]`: Index 5 out of range/);
  });
});
