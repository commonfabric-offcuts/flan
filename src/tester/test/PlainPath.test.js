import { PlainPath } from 'flan-tester/conformance/PlainPath.js';

describe('of()', () => {
  test.each`
    path                  | expected
    ${'a.flan'}           | ${'a.flan'}
    ${'./a.flan'}         | ${'a.flan'}
    ${'a//b/./c.flan'}    | ${'a/b/c.flan'}
    ${'tools/../a.flan'}  | ${'a.flan'}
    ${'../a.flan'}        | ${'../a.flan'}
    ${'a/../../b.flan'}   | ${'a/../../b.flan'}
    ${'/a/../b.flan'}     | ${'/a/../b.flan'}
  `('gives `$expected` for `$path`', ({ path, expected }) => {
    expect(PlainPath.of(path)).toBe(expected);
  });
});

describe('kindOf()', () => {
  const NAMES = ['a.flan', 'b/c/d.flan'];

  test.each`
    path              | expected
    ${'a.flan'}       | ${'other'}
    ${'./b/../a.flan'} | ${'other'}
    ${'b'}            | ${'directory'}
    ${'b/c/'}         | ${'directory'}
    ${'.'}            | ${'directory'}
    ${'./'}           | ${'directory'}
    ${'a.flan/'}      | ${null}
    ${'a'}            | ${null}
    ${'b/d'}          | ${null}
    ${''}             | ${null}
    ${'../a.flan'}    | ${null}
    ${'/b'}           | ${null}
  `('gives `$expected` for `$path`', ({ path, expected }) => {
    expect(PlainPath.kindOf(path, NAMES)).toBe(expected);
  });
});
