import { FabrivalArgumentError } from '@this/error';

import { ForwardSearch } from '#p/ForwardSearch';

describe('ForwardSearch', () => {
  test('finds the first occurrence at or after each position', () => {
    const text   = 'ab-ab--ab';
    const search = new ForwardSearch(text, 'ab');

    for (let from = 0; from <= text.length + 1; from++) {
      expect(search.indexFrom(from)).toBe(text.indexOf('ab', from));
    }
  });

  test('answers the same in any order of positions', () => {
    const text   = 'xyyxyx';
    const search = new ForwardSearch(text, 'x');

    for (const from of [5, 0, 4, 4, 1, 6, 2, 0, 3]) {
      expect(search.indexFrom(from)).toBe(text.indexOf('x', from));
    }
  });

  test('answers `-1` when there is no occurrence', () => {
    const search = new ForwardSearch('aaa', 'b');

    expect(search.indexFrom(0)).toBe(-1);
    expect(search.indexFrom(2)).toBe(-1);
    expect(search.indexFrom(0)).toBe(-1);
  });

  test('checks its arguments', () => {
    expect(() => new ForwardSearch(1, 'a')).toThrow(FabrivalArgumentError);
    expect(() => new ForwardSearch('a', '')).toThrow(FabrivalArgumentError);
    expect(() => new ForwardSearch('a', null)).toThrow(FabrivalArgumentError);
  });
});
