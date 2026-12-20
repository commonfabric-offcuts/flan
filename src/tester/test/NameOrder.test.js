import { NameOrder } from 'flan-tester/reference/NameOrder.js';

test('sorts by name, with case ignored but between names alike otherwise', () => {
  const items = ['b', 'a', 'C', 'B', '_x'].map((name) => ({ name }));

  expect(NameOrder.sorted(items).map(({ name }) => name))
    .toStrictEqual(['_x', 'a', 'B', 'b', 'C']);
  expect(NameOrder.compare('a', 'a')).toBe(0);
});
