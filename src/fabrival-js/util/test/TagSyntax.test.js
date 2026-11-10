import { TagSyntax } from '@this/util';

describe('isTag()', () => {
  test.each`
    text                      | expected
    ${'fid1'}                 | ${true}
    ${'sha256'}               | ${true}
    ${'quote'}                | ${true}
    ${'widget'}               | ${true}
    ${'Bytes@1'}              | ${true}
    ${'Donut@2'}              | ${true}
    ${'x@10'}                 | ${true}
    ${'a.Widget@2'}           | ${true}
    ${'com.example.Widget@2'} | ${true}
    ${'A.b.c@1'}              | ${true}
    ${'a.widget@99'}          | ${true}
    ${'a'.repeat(300)}        | ${true}
    ${''}                     | ${false}
    ${'core.Globals'}         | ${false}
    ${'a.b'}                  | ${false}
    ${'Donut@0'}              | ${false}
    ${'Donut@01'}             | ${false}
    ${'Donut@'}               | ${false}
    ${'Donut@x'}              | ${false}
    ${'@1'}                   | ${false}
    ${'1a'}                   | ${false}
    ${'a.1b@1'}               | ${false}
    ${'a..b@1'}               | ${false}
    ${'.a@1'}                 | ${false}
    ${'a.@1'}                 | ${false}
    ${'a@1.b@1'}              | ${false}
    ${'x-y'}                  | ${false}
    ${'Odd Tag'}              | ${false}
    ${'a_b'}                  | ${false}
    ${'é'}                    | ${false}
    ${'a\n'}                  | ${false}
  `('returns $expected for $text', ({ text, expected }) => {
    expect(TagSyntax.isTag(text)).toBe(expected);
  });
});

describe('isTypeTag()', () => {
  test.each`
    text                      | expected
    ${'Bytes@1'}              | ${true}
    ${'bytes@1'}              | ${true}
    ${'quote@1'}              | ${true}
    ${'Abc123@1234'}          | ${true}
    ${'Sys.Boop@1'}           | ${true}
    ${'sys.beep.Boop@1'}      | ${true}
    ${'a.widget@99'}          | ${true}
    ${'core.Globals@1'}       | ${true}
    ${`${'a'.repeat(300)}@1`} | ${true}
    ${''}                     | ${false}
    ${'Bytes'}                | ${false}
    ${'widget'}               | ${false}
    ${'quote'}                | ${false}
    ${'fid1'}                 | ${false}
    ${'sha256'}               | ${false}
    ${'sys.Boop'}             | ${false}
    ${'core.Globals'}         | ${false}
    ${'sys_x.Boop@1'}         | ${false}
    ${'By-tes@1'}             | ${false}
    ${'1Bytes@1'}             | ${false}
    ${'.Boop@1'}              | ${false}
    ${'sys..Boop@1'}          | ${false}
    ${'Bytes@0'}              | ${false}
    ${'Bytes@01'}             | ${false}
    ${'Bytes@1.0'}            | ${false}
    ${'Bytes@'}               | ${false}
    ${'@1'}                   | ${false}
    ${'a@1.b@1'}              | ${false}
    ${' Bytes@1'}             | ${false}
    ${'Bytes@1\n'}            | ${false}
  `('returns $expected for $text', ({ text, expected }) => {
    expect(TagSyntax.isTypeTag(text)).toBe(expected);
  });
});

describe('isUnquoted() and unquotedFlaw()', () => {
  test.each`
    text                      | flaw
    ${'fid1'}                 | ${null}
    ${'Tag@1'}                | ${null}
    ${'a.b.c@2'}              | ${null}
    ${'core.Globals'}         | ${null}
    ${'a.b'}                  | ${null}
    ${'sym.x@2'}              | ${null}
    ${'a'.repeat(300)}        | ${null}
    ${''}                     | ${'name'}
    ${'1abc'}                 | ${'name'}
    ${'a..b'}                 | ${'name'}
    ${'.a'}                   | ${'name'}
    ${'a.'}                   | ${'name'}
    ${'a.1'}                  | ${'name'}
    ${'a_b'}                  | ${'name'}
    ${'x-y'}                  | ${'name'}
    ${'@1'}                   | ${'name'}
    ${'Abc@0'}                | ${'version'}
    ${'a.b@0'}                | ${'version'}
    ${'Abc@01'}               | ${'version'}
    ${'Abc@'}                 | ${'version'}
    ${'Abc@x'}                | ${'version'}
    ${'a@1@2'}                | ${'version'}
    ${'a@1.b'}                | ${'version'}
  `('finds $flaw for $text', ({ text, flaw }) => {
    expect(TagSyntax.unquotedFlaw(text)).toBe(flaw);
    expect(TagSyntax.isUnquoted(text)).toBe(flaw === null);
  });
});

describe('isUnquotedKey()', () => {
  test.each`
    text                         | expected
    ${'a'}                       | ${true}
    ${'Tag@1'}                   | ${true}
    ${'com.example.Thing@2'}     | ${true}
    ${'fid1'}                    | ${true}
    ${'true'}                    | ${true}
    ${'a'.repeat(300)}           | ${true}
    ${'0'}                       | ${true}
    ${'10'}                      | ${true}
    ${'1234567890123456789012'}  | ${true}
    ${''}                        | ${false}
    ${'a.b'}                     | ${false}
    ${'core.Globals'}            | ${false}
    ${'a@0'}                     | ${false}
    ${'a@01'}                    | ${false}
    ${'a@1.b'}                   | ${false}
    ${'@sym'}                    | ${false}
    ${'01'}                      | ${false}
    ${'-1'}                      | ${false}
    ${'+1'}                      | ${false}
    ${'1_000'}                   | ${false}
    ${'1.5'}                     | ${false}
    ${'1a'}                      | ${false}
    ${'a_b'}                     | ${false}
    ${'x y'}                     | ${false}
    ${'10\n'}                    | ${false}
    ${'a\n'}                     | ${false}
  `('returns $expected for $text', ({ text, expected }) => {
    expect(TagSyntax.isUnquotedKey(text)).toBe(expected);
  });

  test('agrees with isTag() on every tag', () => {
    for (const text of ['a', 'Tag@1', 'a.b@1', 'a.b', 'a@0', '1a', '']) {
      expect(TagSyntax.isUnquotedKey(text)).toBe(TagSyntax.isTag(text));
    }
  });
});
