import { SampleSummary } from 'fabrival-tester/bench/SampleSummary.js';

describe('of()', () => {
  test('summarizes one measurement', () => {
    const s = SampleSummary.of([7]);

    expect([s.median, s.min, s.max, s.count]).toStrictEqual([7, 7, 7, 1]);
  });

  test('takes the middle of an odd number, in order', () => {
    const s = SampleSummary.of([30, 10, 1000, 20, 25]);

    expect([s.median, s.min, s.max, s.count])
      .toStrictEqual([25, 10, 1000, 5]);
  });

  test('takes the mean of the middle two of an even number', () => {
    const s = SampleSummary.of([4, 1, 3, 2]);

    expect([s.median, s.min, s.max, s.count]).toStrictEqual([2.5, 1, 4, 4]);
  });

  test('leaves its argument as it was', () => {
    const values = [3, 1, 2];

    SampleSummary.of(values);
    expect(values).toStrictEqual([3, 1, 2]);
  });

  test.each`
    values
    ${[]}
    ${[1, Number.NaN]}
    ${[Number.POSITIVE_INFINITY]}
    ${['1']}
    ${null}
  `('throws for $values', ({ values }) => {
    expect(() => SampleSummary.of(values)).toThrow();
  });
});
