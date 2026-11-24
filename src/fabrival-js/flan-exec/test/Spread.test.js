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

    expect(() => new Spread('instance', '...[1]', expression))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: a number for a string, on purpose
    expect(() => new Spread('array', 1, expression))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: a `FabricInt` for an `Expression`, on purpose
    expect(() => new Spread('array', '...[1]', new FabricInt(1n)))
      .toThrow(FabrivalArgumentError);

    const spread = new Spread('array', '...[1]', expression);

    expect(spread.position).toBe('array');
    expect(spread.text).toBe('...[1]');
    expect(spread.expression).toBe(expression);
    expect(spread).not.toBeInstanceOf(BaseFabricValue);
    expect(Object.isFrozen(spread)).toBe(true);
  });

  test('evaluates to its expression\'s result, of the type its position takes', () => {
    const spread = new Spread('record', '...x', FlanParser.parseExpression('x'));
    const env    = Environment.EMPTY.with('x', new FabricInt(1n));

    expect(FreeVariables.of(spread)).toStrictEqual(['x']);
    expect(() => evaluateSpread(spread, env)).toThrow(FabrivalRuntimeError);
    expect(() => evaluateSpread(spread, env)).toThrow('In record spread `...x`: Record spread must be a value of type `record`; got `int`.');
    expect(evaluateSpread(
      new Spread('array', '...[1]', FlanParser.parseExpression('[1]')), env)
      .typeName).toBe('array');
    expect(() => evaluateSpread(
      new Spread('argument', '...x', FlanParser.parseExpression('x')), env))
      .toThrow('In argument spread `...x`: Argument spread must be a value of type `array`; got `int`.');
  });

  test.each`
    array                           | index
    ${'[void]'}                     | ${0}
    ${'[1, 2, void]'}               | ${2}
    ${'[1, void * 3, 2]'}           | ${1}
    ${'[1, 2, void * 4000000000]'}  | ${2}
  `('as an argument, has no holes: $array has one at $index', ({ array, index }) => {
    const spread = new Spread('argument', `...${array}`, FlanParser.parseExpression(array));

    expect(() => evaluateSpread(spread, Environment.EMPTY))
      .toThrow(`In argument spread \`...${array}\`: Argument spread must not have holes; index ${index} is a hole.`);
  });

  test('as an array entry, may have holes', () => {
    const spread = new Spread('array', '...[void]', FlanParser.parseExpression('[void]'));
    const result =
      /** @type {FabricArray} */ (evaluateSpread(spread, Environment.EMPTY));

    expect(result).toBeInstanceOf(FabricArray);
    expect(result.length).toBe(1);
    expect(result.size).toBe(0);
  });
});
