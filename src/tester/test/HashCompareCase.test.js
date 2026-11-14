import { HashCompareCase } from 'fabrival-tester/bench/HashCompareCase.js';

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
