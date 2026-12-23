import { SourceName } from '@this/error';

describe('ofEntry()', () => {
  test('has the number of the entry', () => {
    expect(SourceName.ofEntry(5)).toBe('(entry #5)');
  });

  test.each([0, -1, 1.5, NaN, '1', null])('does not take `%s`', (number) => {
    expect(() => SourceName.ofEntry(/** @type {*} */ (number)))
      .toThrow(/`number` must be of type `positive integer`/);
  });
});
