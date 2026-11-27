import { BaseFabricValue, FabricArray, FabricInt } from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { FreeVariables, Spread } from '@this/flan-ast';
import { Environment, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { SpreadExec } from '#p/SpreadExec';
import { Translator } from '#p/Translator';

/**
 * Evaluates a spread, as its record construction does.
 *
 * @param {Spread} spread The spread.
 * @param {Environment} env The environment.
 * @returns {*} The value.
 */
const evaluateSpread = (spread, env) =>
  new SpreadExec(Translator.translateExpression(spread.expression),
    spread.span)
    .evaluate(env);

/**
 * Makes a function which evaluates the text of an expression, for a check
 * that it throws.
 *
 * @param {string} text The text.
 * @param {Environment} env The environment.
 * @returns {() => *} The function.
 */
const runner = (text, env) => () =>
  Translator.translateExpression(FlanParser.parseExpression(text))
    .evaluateElseNull(env);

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

  test('evaluates to its expression\'s result, which must be a record', () => {
    const span   = { path: 'p', start: 2, length: 4 };
    const spread = new Spread(FlanParser.parseExpression('x'), span);
    const env    = Environment.EMPTY.with('x', new FabricInt(1n));

    expect(FreeVariables.of(spread)).toStrictEqual(['x']);
    expect(() => evaluateSpread(spread, env))
      .toThrow(FabrivalRuntimeError);
    expect(() => evaluateSpread(spread, env))
      .toThrow('p@2+4: Record spread must be a value of type `record`; got `int`.');
    expect(evaluateSpread(
      new Spread(FlanParser.parseExpression('{ a: 1 }')), env)
      .typeName).toBe('record');
    expect(runner('[1].f(...x)', env))
      .toThrow('Arguments must be a value of type `array`; got `int`.');
  });

  test('is a node only in a record construction', () => {
    const env = Environment.EMPTY.with('x', new FabricInt(1n));
    const run = (text) => runner(text, env);

    // In an array literal, a spread is not a node: its array is an argument
    // of the `concat` call the literal desugars to.
    expect(run('[...x]'))
      .toThrow('Argument 1 of `.concat()` must be a value of type `array`');
    expect(run('{ ...x }')).toThrow('Record spread must be a value of type `record`');
    // Among a call's arguments, a spread is not a node either: the call is
    // an `Apply`, whose arguments' expression is the spread's operand.
    expect(run('[1].f(...x)')).toThrow('Arguments must be a value of type `array`');
  });

  test.each`
    array                           | index
    ${'[void]'}                     | ${0}
    ${'[1, 2, void]'}               | ${2}
    ${'[1, void * 3, 2]'}           | ${1}
    ${'[1, 2, void * 4000000000]'}  | ${2}
  `('among arguments, has no holes: $array has one at $index', ({ array, index }) => {
    const run = runner(`intrinsics.array(...${array})`,
      new Vat().globalEnvironment);

    expect(run)
      .toThrow(`Arguments must not have holes; index ${index} is a hole.`);
  });

  test('in an array literal, its array may have holes', () => {
    // There, a spread is not a node: its array is an argument of the
    // `concat` call the literal desugars to, which keeps holes.
    const result = /** @type {FabricArray} */ (
      Translator.translateExpression(FlanParser.parseExpression('[...[void]]'))
        .evaluateElseNull(Environment.EMPTY));

    expect(result).toBeInstanceOf(FabricArray);
    expect(result.length).toBe(1);
    expect(result.size).toBe(0);
  });
});
