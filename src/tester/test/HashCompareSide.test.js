import { HashCompareCase } from 'fabrival-tester/bench/HashCompareCase.js';
import { HashCompareSide } from 'fabrival-tester/bench/HashCompareSide.js';

describe('HashCompareSide', () => {
  /**
   * Makes a side whose "digest" of a value is its bytes, or the value
   * itself as one byte.
   *
   * @param {(v: *) => *} [valueOf] Makes a value from data.
   * @returns {HashCompareSide} The side.
   */
  const sideOf = (valueOf = (d) => d) => new HashCompareSide({
    runtime:  'test',
    valueOf,
    digestOf: (v) => Uint8Array.of(v),
    backends: [{ name: 'echo', digest: (b) => b }]
  });

  const own = (name, values) => new HashCompareCase(name, () => values);

  test('gives each case\'s digests, in hex, in the order of its values', () => {
    const result = sideOf((d) => d + 1)
      .digests([own('x', [0, 14]), own('y', [254])]);

    expect(result).toStrictEqual({
      runtime: 'test',
      digests: { x: ['01', '0f'], y: ['ff'] }
    });
  });

  test('times each case and each backend on each size', () => {
    const result = sideOf().times([own('x', [1, 2])], 5);

    expect(Object.keys(result.cases)).toStrictEqual(['x']);
    expect(result.cases.x).toBeGreaterThan(0);
    expect(Object.keys(result.backends))
      .toStrictEqual(['32B', '1KiB', '1MiB']);
    expect(Object.keys(result.backends['1KiB'])).toStrictEqual(['echo']);
  });

  test('hexOf() gives two lowercase digits a byte', () => {
    expect(HashCompareSide.hexOf(Uint8Array.of(0, 10, 171, 255)))
      .toBe('000aabff');
  });

  describe('mismatchesOf()', () => {
    test('finds no difference between equal digests', () => {
      const d = { a: ['00', '11'], b: ['22'] };

      expect(HashCompareSide.mismatchesOf(d, structuredClone(d)))
        .toStrictEqual([]);
    });

    test('reports each value whose digests differ, a count that differs, and a case one side lacks', () => {
      const first  = { a: ['00', '11', '22'], b: ['33'], c: ['44'] };
      const second = { a: ['00', '99', '88'], b: ['33', '55'], d: ['66'] };

      expect(HashCompareSide.mismatchesOf(first, second)).toStrictEqual([
        'a: value 1: 11 against 99',
        'a: value 2: 22 against 88',
        'b: 1 values against 2',
        'c: hashed on one side only',
        'd: hashed on one side only'
      ]);
    });
  });
});
