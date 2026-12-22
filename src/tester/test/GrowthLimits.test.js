import { GrowthLimits } from 'flan-tester/growth/GrowthLimits.js';

describe('isTimeTooLong()', () => {
  test.each`
    growth                       | times   | expected
    ${'in proportion'}           | ${4}    | ${false}
    ${'of `n log n`'}            | ${4.7}  | ${false}
    ${'in proportion, unevenly'} | ${7}    | ${false}
    ${'of the square'}           | ${16}   | ${true}
    ${'of the square, unevenly'} | ${9}    | ${true}
  `('is $expected for growth $growth', ({ times, expected }) => {
    expect(GrowthLimits.isTimeTooLong(20, 20 * times)).toBe(expected);
  });
});

describe('isSessionTooLarge()', () => {
  const [early, late] = GrowthLimits.SESSION_ENTRIES;

  test.each`
    bytes  | expected
    ${0}   | ${false}
    ${20}  | ${false}
    ${100} | ${true}
    ${200} | ${true}
  `('is $expected where each entry leaves $bytes bytes', ({ bytes, expected }) => {
    const growthKib = ((late - early) * bytes) / 1024;

    expect(GrowthLimits.isSessionTooLarge(6000, 6000 + growthKib))
      .toBe(expected);
  });

  test('is `false` where the session holds less than it did', () => {
    expect(GrowthLimits.isSessionTooLarge(6000, 4000)).toBe(false);
  });
});
