import { FlanArgError } from '@this/flan';

import { Source } from '#p/Source';

describe('Source', () => {
  test('is either text or a path, never both', () => {
    const text = Source.forValue(2, '[1]');
    const file = Source.forPath('-', false);

    expect(text.name).toBe('--read-value #2');
    expect(text.hasText).toBe(true);
    expect(text.text).toBe('[1]');
    expect(text.oneValue).toBe(true);
    expect(() => text.path).toThrow(FlanArgError);

    expect(file.name).toBe('stdin');
    expect(file.hasText).toBe(false);
    expect(file.path).toBe('-');
    expect(() => file.text).toThrow(FlanArgError);
    expect(Object.isFrozen(file)).toBe(true);
  });

  test('tells whether it is stdin', () => {
    expect(Source.forPath('-', false).isStdin).toBe(true);
    expect(Source.forPath('./-', false).isStdin).toBe(false);
    expect(Source.forPath('x.fval', false).isStdin).toBe(false);
    expect(Source.forValue(1, '-').isStdin).toBe(false);
  });

  test('throws an argument error for bad parts', () => {
    expect(() => new Source('x', 'a', 'b', true))
      .toThrow(FlanArgError);
    expect(() => new Source('x', null, null, true))
      .toThrow(FlanArgError);
    // @ts-expect-error: a string for a boolean, on purpose
    expect(() => new Source('x', 'a', null, 'yes'))
      .toThrow(FlanArgError);
  });
});
