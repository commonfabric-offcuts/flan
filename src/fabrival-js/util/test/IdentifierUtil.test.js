import { IdentifierUtil } from '@this/util';

describe('isIdentifier()', () => {
  test.each`
    string            | expected
    ${'a'}            | ${true}
    ${'Z'}            | ${true}
    ${'a1'}           | ${true}
    ${'Florp99x'}     | ${true}
    ${'a'.repeat(100)} | ${true}
    ${'a_b'}          | ${true}
    ${'_'}            | ${true}
    ${'__'}           | ${true}
    ${'_a'}           | ${true}
    ${'_1'}           | ${true}
    ${'a_'}           | ${true}
    ${'a__b'}         | ${true}
    ${'_true'}        | ${true}
    ${`a${'_'.repeat(99)}`} | ${true}
    ${'_'.repeat(100)} | ${true}
    ${''}             | ${false}
    ${'1'}            | ${false}
    ${'1a'}           | ${false}
    ${'1_'}           | ${false}
    ${'a-b'}          | ${false}
    ${'a$b'}          | ${false}
    ${'a.b'}          | ${false}
    ${'a b'}          | ${false}
    ${'é'}            | ${false}
    ${'a'.repeat(101)} | ${false}
    ${'a'.repeat(300)} | ${false}
    ${`a${'_'.repeat(100)}`} | ${false}
    ${'_'.repeat(101)} | ${false}
  `('returns $expected for $string', ({ string, expected }) => {
    expect(IdentifierUtil.isIdentifier(string)).toBe(expected);
  });
});
