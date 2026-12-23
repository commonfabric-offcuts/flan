import { SourceName } from '@this/error';

describe('ofEntry()', () => {
  test('has the number of the entry', () => {
    expect(SourceName.ofEntry(5)).toMatch(/\b5\b|[a-z]5$/);
    expect(SourceName.ofEntry(5)).not.toBe(SourceName.ofEntry(15));
  });

  test.each([0, -1, 1.5, NaN, '1', null])('does not take `%s`', (number) => {
    expect(() => SourceName.ofEntry(/** @type {*} */ (number)))
      .toThrow(/`number` must be of type `positive integer`/);
  });
});
