import { IdentifierUtil } from '@this/text-syntax';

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

describe('nameTextOf()', () => {
  test.each`
    name          | expected
    ${'length'}   | ${'length'}
    ${'_x'}       | ${'_x'}
    ${'get length'} | ${'"get length"'}
    ${'op +'}     | ${'"op +"'}
    ${'1a'}       | ${'"1a"'}
    ${''}         | ${'""'}
    ${'a"b'}      | ${'"a\\"b"'}
    ${'a\tb'}     | ${'"a\\tb"'}
    ${'\x01\x02'} | ${'"\\u{1,2}"'}
    ${'a\x9bb'}   | ${'"a\\u{9b}b"'}
    ${'\u2028\ufeff'} | ${'"\\u{2028,feff}"'}
    ${'\ud800'}   | ${'"\\u{d800}"'}
  `('$name', ({ name, expected }) => {
    expect(IdentifierUtil.nameTextOf(name)).toBe(expected);
  });
});

describe('loneNameTextOf()', () => {
  test.each`
    name            | expected
    ${'length'}     | ${'length'}
    ${'from'}       | ${'from'}
    ${'get length'} | ${'"get length"'}
    ${''}           | ${'""'}
    ${'\ud800'}     | ${'"\\u{d800}"'}
    ${'import'}     | ${'"import"'}
    ${'this'}       | ${'"this"'}
  `('$name', ({ name, expected }) => {
    expect(IdentifierUtil.loneNameTextOf(name)).toBe(expected);
  });
});
