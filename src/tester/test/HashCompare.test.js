import { HashCompareCase } from 'fabrival-tester/bench/HashCompareCase.js';
import { HashCompareSide } from 'fabrival-tester/bench/HashCompareSide.js';

describe('HashCompareCase', () => {
  test('names every case, in a fixed order, without making their values', () => {
    let made = 0;
    const cases = HashCompareCase.all();

    expect(cases.map((c) => c.name)).toStrictEqual([
      'doc-records', 'doc-numbers', 'doc-strings', 'doc-stream',
      'doc-tag-records', 'doc-binary', 'labs-small-object',
      'labs-medium-object', 'labs-large-tree', 'labs-small-array',
      'labs-large-array', 'labs-unclaimed', 'labs-assertion-16KB',
      'labs-sparse-array', 'string-short-ascii', 'string-short-nonascii',
      'string-long-ascii', 'string-long-nonascii',
      'string-long-lone-surrogates', 'distinct-long-ascii',
      'distinct-long-nonascii', 'distinct-long-lone-surrogates',
      'distinct-assertion-16KB'
    ]);

    // A case of one's own, to see when its values are made.
    const own = new HashCompareCase('own', () => {
      made++;
      return [1, 2];
    });

    expect(made).toBe(0);
    expect(own.values).toStrictEqual([1, 2]);
    expect(own.values).toBe(own.values);
    expect(made).toBe(1);
  });

  test('selects the cases whose name contains the text', () => {
    const cases = HashCompareCase.all();

    expect(HashCompareCase.select(cases, 'labs-s').map((c) => c.name))
      .toStrictEqual(
        ['labs-small-object', 'labs-small-array', 'labs-sparse-array']);
    expect(HashCompareCase.select(cases, '')).toHaveLength(cases.length);
    expect(HashCompareCase.select(cases, 'nothing')).toHaveLength(0);
  });

  test('makes the same values every time', () => {
    const [a] = HashCompareCase.select(HashCompareCase.all(), 'labs-sparse');
    const [b] = HashCompareCase.select(HashCompareCase.all(), 'labs-sparse');

    expect(a.values).not.toBe(b.values);
    expect(a.values).toStrictEqual(b.values);

    // The holes stay holes.
    expect(Object.keys(a.values[0])).toHaveLength(34);
  });

  test('throws for a case with no values', () => {
    expect(() => new HashCompareCase('none', () => []).values).toThrow();
  });
});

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
