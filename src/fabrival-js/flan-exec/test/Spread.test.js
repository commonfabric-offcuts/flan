import { BaseFabricValue, FabricArray, FabricInt } from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { FreeVariables, Spread } from '@this/flan-ast';
import { Environment } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { SpreadExec } from '#p/SpreadExec';
import { Translator } from '#p/Translator';

/**
 * Evaluates a spread, as its construction or call does.
 *
 * @param {Spread} spread The spread.
 * @param {string} place Where it stands: `array`, `record`, or `argument`.
 * @param {Environment} env The environment.
 * @returns {*} The value.
 */
const evaluateSpread = (spread, place, env) =>
  new SpreadExec(place, Translator.translateExpression(spread.expression),
    spread.span)
    .evaluate(env);

describe('Spread', () => {
  test('checks its arguments', () => {
    const expression = FlanParser.parseExpression('[1]');

    // @ts-expect-error: a string for an expression, on purpose
    expect(() => new Spread('array'))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: a number for a span, on purpose
    expect(() => new Spread(expression, 7))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: a `FabricInt` for an expression node, on purpose
    expect(() => new Spread(new FabricInt(1n)))
      .toThrow(FabrivalArgumentError);

    const spread = new Spread(expression);

    expect(spread.kind).toBe('spread');
    expect(spread.span).toBe(null);
    expect(spread.expression).toBe(expression);
    expect(spread).toBeInstanceOf(BaseFabricValue);
    expect(Object.isFrozen(spread)).toBe(true);
  });

  test('evaluates to its expression\'s result, of the type its place takes', () => {
    const span   = { path: 'p', start: 2, length: 4 };
    const spread = new Spread(FlanParser.parseExpression('x'), span);
    const env    = Environment.EMPTY.with('x', new FabricInt(1n));

    expect(FreeVariables.of(spread)).toStrictEqual(['x']);
    expect(() => evaluateSpread(spread, 'record', env))
      .toThrow(FabrivalRuntimeError);
    expect(() => evaluateSpread(spread, 'record', env))
      .toThrow('p@2+4: Record spread must be a value of type `record`; got `int`.');
    expect(evaluateSpread(
      new Spread(FlanParser.parseExpression('[1]')), 'array', env)
      .typeName).toBe('array');
    expect(() => evaluateSpread(spread, 'argument', env))
      .toThrow('p@2+4: Argument spread must be a value of type `array`; got `int`.');
  });

  test('its place, in a parsed construction or call, is where it stands', () => {
    const env = Environment.EMPTY.with('x', new FabricInt(1n));
    const run = (text) => () =>
      Translator.translateExpression(FlanParser.parseExpression(text))
        .evaluateElseNull(env);

    expect(run('[...x]')).toThrow('Array spread must be a value of type `array`');
    expect(run('{ ...x }')).toThrow('Record spread must be a value of type `record`');
    expect(run('[1].f(...x)')).toThrow('Argument spread must be a value of type `array`');
  });

  test.each`
    array                           | index
    ${'[void]'}                     | ${0}
    ${'[1, 2, void]'}               | ${2}
    ${'[1, void * 3, 2]'}           | ${1}
    ${'[1, 2, void * 4000000000]'}  | ${2}
  `('as an argument, has no holes: $array has one at $index', ({ array, index }) => {
    const span   = { path: 'p', start: 0, length: array.length + 3 };
    const spread = new Spread(FlanParser.parseExpression(array), span);

    expect(() => evaluateSpread(spread, 'argument', Environment.EMPTY))
      .toThrow(`p@0+${array.length + 3}: Argument spread must not have holes; index ${index} is a hole.`);
  });

  test('as an array entry, may have holes', () => {
    const spread = new Spread(FlanParser.parseExpression('[void]'));
    const result = /** @type {FabricArray} */ (
      evaluateSpread(spread, 'array', Environment.EMPTY));

    expect(result).toBeInstanceOf(FabricArray);
    expect(result.length).toBe(1);
    expect(result.size).toBe(0);
  });
});
