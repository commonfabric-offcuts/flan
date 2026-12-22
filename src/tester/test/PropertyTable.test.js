import { PropertyTable } from 'flan-tester/unicode/PropertyTable.js';

test('has a row for each combination of values, and each run of them', () => {
  const table = new PropertyTable([
    ['a', 'a', 'a',   'b',   'b',  'a', 'b'],
    [true, true, false, false, false, true, false]
  ]);

  expect(table.rows)
    .toStrictEqual([['a', true], ['a', false], ['b', false]]);
  expect(table.runs).toStrictEqual([2, 0, 1, 1, 2, 2, 1, 0, 1, 2]);
});
