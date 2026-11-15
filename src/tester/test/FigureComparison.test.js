import { FigureComparison } from 'fabrival-tester/bench/FigureComparison.js';

/**
 * Makes a comparison of one case, from each side's measurements.
 *
 * @param {string} unit The unit.
 * @param {Array<number>} first The first side's measurements.
 * @param {Array<number>} second The second side's.
 * @returns {FigureComparison} The comparison.
 */
function comparisonOf(unit, first, second) {
  const result = new FigureComparison('a', 'b');

  for (const v of first) {
    result.add('a', 'case', unit, v);
  }

  for (const v of second) {
    result.add('b', 'case', unit, v);
  }

  return result;
}

describe('rows()', () => {
  test('summarizes each side and takes the ratio of the medians', () => {
    const [row] = comparisonOf('ns/call', [10, 30, 20], [5, 4, 6]).rows();

    expect([row.name, row.unit]).toStrictEqual(['case', 'ns/call']);
    expect([row.first?.median, row.first?.min, row.first?.max])
      .toStrictEqual([20, 10, 30]);
    expect([row.second?.median, row.second?.min, row.second?.max])
      .toStrictEqual([5, 4, 6]);
    expect(row.ratio).toBe(0.25);
  });

  test.each`
    unit         | first           | second          | verdict
    ${'ns/call'} | ${[10, 11, 12]} | ${[5, 6, 7]}    | ${'better'}
    ${'ns/call'} | ${[5, 6, 7]}    | ${[10, 11, 12]} | ${'worse'}
    ${'ns/hash'} | ${[10, 11, 12]} | ${[5, 6, 7]}    | ${'better'}
    ${'B/char'}  | ${[10, 11, 12]} | ${[5, 6, 7]}    | ${'better'}
    ${'MB/s'}    | ${[10, 11, 12]} | ${[5, 6, 7]}    | ${'worse'}
    ${'MB/s'}    | ${[5, 6, 7]}    | ${[10, 11, 12]} | ${'better'}
    ${'MB/s'}    | ${[5, 6, 10]}   | ${[10, 11, 12]} | ${'~'}
    ${'ns/call'} | ${[5, 9, 7]}    | ${[6, 8, 7]}    | ${'~'}
    ${'furlong'} | ${[10, 11, 12]} | ${[5, 6, 7]}    | ${null}
    ${'ns/call'} | ${[10, 11]}     | ${[5, 6, 7]}    | ${null}
    ${'ns/call'} | ${[10, 11, 12]} | ${[5, 6]}       | ${null}
  `('gives the verdict $verdict for $unit, $first against $second', ({ unit, first, second, verdict }) => {
    expect(comparisonOf(unit, first, second).rows()[0].verdict).toBe(verdict);
  });

  test('gives a side with no measurements no summary, and the case no ratio', () => {
    const [row] = comparisonOf('ns/call', [1, 2, 3], []).rows();

    expect(row.second).toBeNull();
    expect(row.ratio).toBeNull();
    expect(row.verdict).toBeNull();
  });

  test('keeps the cases in the order they were first added', () => {
    const c = new FigureComparison('a', 'b');

    c.add('b', 'z', 'MB/s', 1);
    c.add('a', 'y', 'MB/s', 1);
    c.add('a', 'z', 'MB/s', 2);

    expect(c.rows().map((r) => r.name)).toStrictEqual(['z', 'y']);
  });
});

describe('add()', () => {
  test('throws for an unknown side', () => {
    expect(() => new FigureComparison('a', 'b').add('c', 'x', 'MB/s', 1))
      .toThrow();
  });

  test('throws for a second unit for a case', () => {
    const c = new FigureComparison('a', 'b');

    c.add('a', 'x', 'MB/s', 1);
    expect(() => c.add('b', 'x', 'ns/call', 1)).toThrow();
  });
});

describe('format()', () => {
  test('gives a heading, then a line per case with medians, spreads, ratio, and verdict', () => {
    const c = comparisonOf('ns/call', [10, 30, 20], [5, 4, 6]);

    c.add('a', 'other', 'MB/s', 2500);

    expect(c.format()).toStrictEqual([
      'case   unit                            a                         b   ratio  verdict',
      'case   ns/call          20.0 (10.0-30.0)          5.00 (4.00-6.00)   0.250  better',
      'other  MB/s             2500 (2500-2500)                         -       -'
    ]);
  });
});

describe('higherIsBetter()', () => {
  test.each`
    unit         | expected
    ${'MB/s'}    | ${true}
    ${'ns/call'} | ${false}
    ${'ns/hash'} | ${false}
    ${'B/char'}  | ${false}
    ${'B/value'} | ${false}
    ${'B/element'} | ${false}
    ${'ms'}      | ${false}
    ${'parsecs'} | ${null}
  `('returns $expected for $unit', ({ unit, expected }) => {
    expect(FigureComparison.higherIsBetter(unit)).toBe(expected);
  });
});

describe('constructor', () => {
  test('throws for two sides of the same label', () => {
    expect(() => new FigureComparison('a', 'a')).toThrow();
  });
});
