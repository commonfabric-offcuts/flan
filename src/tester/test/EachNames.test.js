import { EachNames } from 'fabrival-tester/browser/EachNames.js';

describe('nameOf()', () => {
  test('`%#` is the row\'s index, whatever the arguments before it', () => {
    expect(EachNames.nameOf('case %#', [10, 20], null, 0)).toBe('case 0');
    expect(EachNames.nameOf('case %#', [10, 20], null, 3)).toBe('case 3');
    expect(EachNames.nameOf('%s and %s, case %#', ['a', 'b'], null, 5))
      .toBe('a and b, case 5');
    expect(EachNames.nameOf('case %#: %s', ['a'], null, 2))
      .toBe('case 2: a');
  });

  test('value placeholders take the arguments in order', () => {
    expect(EachNames.nameOf('%s %d %i %f', ['x', 1, 2, 3.5], null, 0))
      .toBe('x 1 2 3.5');
    expect(EachNames.nameOf('%j %o', [{ a: 1 }, [1, 2]], null, 0))
      .toBe('{"a":1} [1,2]');
    expect(EachNames.nameOf('%p %p', ['q', 5n], null, 0)).toBe('"q" 5n');
    expect(EachNames.nameOf('100%% %s', ['sure'], null, 0))
      .toBe('100% sure');
  });

  test('`$key` refers into an object row', () => {
    const row = { a: 'x', b: 2 };
    expect(EachNames.nameOf('$a and $b, $c', [row], row, 0))
      .toBe('"x" and 2, $c');
  });
});

describe('rowsOf()', () => {
  test('makes rows of an array table', () => {
    expect(EachNames.rowsOf([[1, 2], 3, { a: 4 }], [])).toStrictEqual([
      { args: [1, 2], row: null },
      { args: [3], row: null },
      { args: [{ a: 4 }], row: { a: 4 } }
    ]);
  });

  test('makes object rows of a tagged-template table', () => {
    const strings = Object.assign(['a | b\n', ' | ', '\n', ' | ', '\n'], {
      raw: ['a | b\n', ' | ', '\n', ' | ', '\n']
    });
    expect(EachNames.rowsOf(strings, [1, 2, 3, 4])).toStrictEqual([
      { args: [{ a: 1, b: 2 }], row: { a: 1, b: 2 } },
      { args: [{ a: 3, b: 4 }], row: { a: 3, b: 4 } }
    ]);
  });
});
