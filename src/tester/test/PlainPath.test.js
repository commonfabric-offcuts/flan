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
