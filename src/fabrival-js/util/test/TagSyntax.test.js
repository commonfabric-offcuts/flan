import { IdentifierUtil, TagSyntax } from '@this/util';

// Texts at and past the size limits.
const name  = (n) => 'a'.repeat(n);
const parts = (n) => Array.from({ length: n }, () => 'a').join('.');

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

describe('the size limits', () => {
  test('are ten components, 256 characters each, and a ten-digit version', () => {
    expect(TagSyntax.MAX_COMPONENTS).toBe(10);
    expect(IdentifierUtil.MAX_LENGTH).toBe(256);
    expect(TagSyntax.MAX_VERSION_DIGITS).toBe(10);
  });

  test.each`
    label                               | text                              | tag      | typeTag  | flaw         | key
    ${'ten components'}                 | ${`${parts(10)}@1`}               | ${true}  | ${true}  | ${null}      | ${true}
    ${'eleven components'}              | ${`${parts(11)}@1`}               | ${false} | ${false} | ${'name'}    | ${false}
    ${'ten unversioned components'}     | ${parts(10)}                      | ${false} | ${false} | ${null}      | ${false}
    ${'eleven unversioned components'}  | ${parts(11)}                      | ${false} | ${false} | ${'name'}    | ${false}
    ${'a 256-character name'}           | ${name(256)}                      | ${true}  | ${false} | ${null}      | ${true}
    ${'a 257-character name'}           | ${name(257)}                      | ${false} | ${false} | ${'name'}    | ${false}
    ${'a 256-character versioned name'} | ${`${name(256)}@1`}               | ${true}  | ${true}  | ${null}      | ${true}
    ${'a 257-character versioned name'} | ${`${name(257)}@1`}               | ${false} | ${false} | ${'name'}    | ${false}
    ${'a 256-character prefix'}         | ${`${name(256)}.b@1`}             | ${true}  | ${true}  | ${null}      | ${true}
    ${'a 257-character prefix'}         | ${`${name(257)}.b@1`}             | ${false} | ${false} | ${'name'}    | ${false}
    ${'a 256-character middle'}         | ${`a.${name(256)}.b`}             | ${false} | ${false} | ${null}      | ${false}
    ${'a 257-character middle'}         | ${`a.${name(257)}.b`}             | ${false} | ${false} | ${'name'}    | ${false}
    ${'a ten-digit version'}            | ${'a@1234567890'}                 | ${true}  | ${true}  | ${null}      | ${true}
    ${'an eleven-digit version'}        | ${'a@12345678901'}                | ${false} | ${false} | ${'version'} | ${false}
    ${'a prefixed ten-digit version'}   | ${'a.b@9999999999'}               | ${true}  | ${true}  | ${null}      | ${true}
    ${'a prefixed eleven-digit one'}    | ${'a.b@99999999999'}              | ${false} | ${false} | ${'version'} | ${false}
    ${'a ten-digit leading zero'}       | ${'a@0123456789'}                 | ${false} | ${false} | ${'version'} | ${false}
    ${'every limit at once'}            | ${`${Array(10).fill(name(256)).join('.')}@1234567890`} | ${true} | ${true} | ${null} | ${true}
  `('sorts $label', ({ text, tag, typeTag, flaw, key }) => {
    expect(TagSyntax.isTag(text)).toBe(tag);
    expect(TagSyntax.isTypeTag(text)).toBe(typeTag);
    expect(TagSyntax.unquotedFlaw(text)).toBe(flaw);
    expect(TagSyntax.isUnquoted(text)).toBe(flaw === null);
    expect(TagSyntax.isUnquotedKey(text)).toBe(key);
  });

  test.each`
    text                           | length | expected
    ${`${name(254)}@1`}            | ${256} | ${true}
    ${`${name(255)}@1`}            | ${257} | ${true}
    ${`${name(256)}@1`}            | ${258} | ${true}
    ${`${name(257)}@1`}            | ${259} | ${false}
    ${`a.${name(254)}@1`}          | ${258} | ${true}
    ${`${parts(10)}.${name(234)}@1`} | ${256} | ${false}
  `('agree on either side of the short-text cutoff, at length $length', ({ text, length, expected }) => {
    expect(text.length).toBe(length);
    expect(TagSyntax.isTag(text)).toBe(expected);
    expect(TagSyntax.isTypeTag(text)).toBe(expected);
    expect(TagSyntax.isUnquoted(text)).toBe(expected);
    expect(TagSyntax.isUnquotedKey(text)).toBe(expected);
  });

  test('leave a whole-number key of any length unquoted', () => {
    expect(TagSyntax.isUnquotedKey('1'.repeat(300))).toBe(true);
  });

  test('keep an identifier exactly a tag of one component and no version', () => {
    for (const text of [name(256), name(257), 'a1', '1a', 'a@1', 'a.b@1']) {
      expect(IdentifierUtil.isIdentifier(text))
        .toBe(TagSyntax.isTag(text) && !/[.@]/.test(text));
    }
  });
});
