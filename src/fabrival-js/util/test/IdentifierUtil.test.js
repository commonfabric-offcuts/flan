import { IdentifierUtil } from '@this/util';

describe('isIdentifier()', () => {
  test.each`
    string            | expected
    ${'a'}            | ${true}
    ${'Z'}            | ${true}
    ${'a1'}           | ${true}
    ${'Florp99x'}     | ${true}
    ${'a'.repeat(100)} | ${true}
    ${''}             | ${false}
    ${'1'}            | ${false}
    ${'1a'}           | ${false}
    ${'a_b'}          | ${false}
    ${'a b'}          | ${false}
    ${'é'}            | ${false}
    ${'a'.repeat(101)} | ${false}
    ${'a'.repeat(300)} | ${false}
  `('returns $expected for $string', ({ string, expected }) => {
    expect(IdentifierUtil.isIdentifier(string)).toBe(expected);
  });
});
