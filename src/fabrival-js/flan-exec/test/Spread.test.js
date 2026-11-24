import { BaseFabricValue, FabricArray, FabricInt } from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { FreeVariables, Spread } from '@this/flan-ast';
import { Environment } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { SpreadExec } from '#p/SpreadExec';
import { Translator } from '#p/Translator';

/**
 * Evaluates a spread, as its construction or access does.
 *
 * @param {Spread} spread The spread.
 * @param {Environment} env The environment.
 * @returns {*} The value.
 */
const evaluateSpread = (spread, env) =>
  new SpreadExec(spread, Translator.translateExpression(spread.expression))
    .evaluate(env);

describe('Spread', () => {
  test('checks its arguments', () => {
    const expression = FlanParser.parseExpression('[1]');

    expect(() => new Spread('instance', expression))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: a string for a span, on purpose
    expect(() => new Spread('array', expression, 'p:0'))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: a `FabricInt` for an `Expression`, on purpose
    expect(() => new Spread('array', new FabricInt(1n)))
      .toThrow(FabrivalArgumentError);

    const spread = new Spread('array', expression);

    expect(spread.position).toBe('array');
    expect(spread.span).toBe(null);
    expect(spread.expression).toBe(expression);
    expect(spread).toBeInstanceOf(BaseFabricValue);
    expect(Object.isFrozen(spread)).toBe(true);
  });

  test('evaluates to its expression\'s result, of the type its position takes', () => {
    const span   = { path: 'p', start: 2, length: 4 };
    const spread = new Spread('record', FlanParser.parseExpression('x'), span);
    const env    = Environment.EMPTY.with('x', new FabricInt(1n));

    expect(FreeVariables.of(spread)).toStrictEqual(['x']);
    expect(() => evaluateSpread(spread, env)).toThrow(FabrivalRuntimeError);
    expect(() => evaluateSpread(spread, env)).toThrow('p@2: Record spread must be a value of type `record`; got `int`.');
    expect(evaluateSpread(
      new Spread('array', FlanParser.parseExpression('[1]')), env)
      .typeName).toBe('array');
    expect(() => evaluateSpread(
      new Spread('argument', FlanParser.parseExpression('x'), span), env))
      .toThrow('p@2: Argument spread must be a value of type `array`; got `int`.');
  });

  test.each`
    array                           | index
    ${'[void]'}                     | ${0}
    ${'[1, 2, void]'}               | ${2}
    ${'[1, void * 3, 2]'}           | ${1}
    ${'[1, 2, void * 4000000000]'}  | ${2}
  `('as an argument, has no holes: $array has one at $index', ({ array, index }) => {
    const span   = { path: 'p', start: 0, length: array.length + 3 };
    const spread =
      new Spread('argument', FlanParser.parseExpression(array), span);

    expect(() => evaluateSpread(spread, Environment.EMPTY))
      .toThrow(`p@0: Argument spread must not have holes; index ${index} is a hole.`);
  });

  test('as an array entry, may have holes', () => {
    const spread = new Spread('array', FlanParser.parseExpression('[void]'));
    const result =
      /** @type {FabricArray} */ (evaluateSpread(spread, Environment.EMPTY));

    expect(result).toBeInstanceOf(FabricArray);
    expect(result.length).toBe(1);
    expect(result.size).toBe(0);
  });
});
