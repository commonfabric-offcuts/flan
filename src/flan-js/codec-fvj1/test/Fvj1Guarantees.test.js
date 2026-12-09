import { Fvj1Guarantees } from '@this/codec-fvj1';
import { FormatLimits } from '@this/util';

describe('the guarantees', () => {
  test.each`
    name                   | figure
    ${'ARRAY_LENGTH'}      | ${2 ** 24}
    ${'BLOB_LENGTH'}       | ${2 ** 24}
    ${'INT_BITS'}          | ${2 ** 19}
    ${'NESTING_DEPTH'}     | ${2 ** 9}
    ${'RECORD_PROPERTIES'} | ${2 ** 14}
    ${'STRING_LENGTH'}     | ${2 ** 24}
    ${'SYMBOL_LENGTH'}     | ${2 ** 10}
  `('`$name` is the manual\'s figure', ({ name, figure }) => {
    expect(Fvj1Guarantees[name]).toBe(figure);
  });

  test('depth is the limit the reader and writer check', () => {
    expect(Fvj1Guarantees.NESTING_DEPTH).toBe(FormatLimits.MAX_DEPTH);
  });

  test('the class is frozen', () => {
    expect(Object.isFrozen(Fvj1Guarantees)).toBe(true);
  });
});
