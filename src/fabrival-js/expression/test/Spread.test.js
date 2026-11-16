import { BaseFabricValue, FabricInt } from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { Environment, Expression } from '@this/expression';

import { Spread } from '#p/Spread';

describe('Spread', () => {
  test('checks its arguments', () => {
    const expression = Expression.parse('[1]');

    expect(() => new Spread('instance', '...[1]', expression))
      .toThrow(FabrivalArgumentError);
    expect(() => new Spread('array', 1, expression))
      .toThrow(FabrivalArgumentError);
    expect(() => new Spread('array', '...[1]', new FabricInt(1n)))
      .toThrow(FabrivalArgumentError);

    const spread = new Spread('array', '...[1]', expression);

    expect(spread.type).toBe('array');
    expect(spread.text).toBe('...[1]');
    expect(spread.expression).toBe(expression);
    expect(spread).not.toBeInstanceOf(BaseFabricValue);
    expect(Object.isFrozen(spread)).toBe(true);
  });

  test('evaluates to its expression\'s result, of its type', () => {
    const spread = new Spread('record', '...x', Expression.parse('x'));
    const env    = Environment.EMPTY.with('x', new FabricInt(1n));

    expect(spread.freeVariables).toStrictEqual(['x']);
    expect(() => spread.evaluate(env)).toThrow(FabrivalRuntimeError);
    expect(() => spread.evaluate(env)).toThrow('In record spread `...x`: Record spread must be a value of type `record`; got `int`.');
    expect(new Spread('array', '...[1]', Expression.parse('[1]'))
      .evaluate(env).typeName).toBe('array');
  });
});
