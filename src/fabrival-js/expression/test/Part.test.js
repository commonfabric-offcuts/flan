import { FabricInt } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';
import { Expression } from '@this/expression';

import { Part } from '#p/Part';

describe('Part', () => {
  test('checks its arguments', () => {
    const expression = Expression.parse('1');

    expect(() => new Part('bogus', '(1)', expression))
      .toThrow(FabrivalArgumentError);
    expect(() => new Part('element', 1, expression))
      .toThrow(FabrivalArgumentError);
    expect(() => new Part('element', '(1)', new FabricInt(1n)))
      .toThrow(FabrivalArgumentError);

    const part = new Part('element', '(1)', expression);

    expect(part.position).toBe('element');
    expect(part.text).toBe('(1)');
    expect(part.expression).toBe(expression);
  });
});
