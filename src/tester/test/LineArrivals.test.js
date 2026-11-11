import { LineArrivals } from 'fabrival-tester/bench/LineArrivals.js';

describe('add()', () => {
  test('counts a line as arrived with the chunk holding its end', () => {
    const a = new LineArrivals();

    a.add('one\ntw', 10);
    a.add('o\n', 20);
    a.add('three\nfour\nfi', 30);
    a.add('', 40);

    expect(a.count).toBe(4);
    expect([0, 1, 2, 3].map((i) => a.timeOf(i)))
      .toStrictEqual([10, 20, 30, 30]);
    expect(a.timeOf(4)).toBeNull();
  });
});

describe('delaysOf()', () => {
  test('pairs each write with its line, after the skipped ones', () => {
    const a = new LineArrivals();

    a.add('start\n', 100);
    a.add('1\n', 205);
    a.add('2\n', 410);

    expect(a.delaysOf([200, 400, 600], 1)).toStrictEqual([5, 10, null]);
  });

  test('skips nothing by default', () => {
    const a = new LineArrivals();

    a.add('1\n2\n', 50);

    expect(a.delaysOf([10, 20])).toStrictEqual([40, 30]);
  });
});
