import { IdentifierUtil } from '@this/text-syntax';
import { TagSyntax } from '@this/util';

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
    ${'a_b'}                  | ${true}
    ${'_'}                    | ${true}
    ${'__'}                   | ${true}
    ${'my_hash'}              | ${true}
    ${'_x@1'}                 | ${true}
    ${'x__y@1'}               | ${true}
    ${'A.b_c.D_@2'}           | ${true}
    ${''}                     | ${false}
    ${'com.example.Draft'}       | ${false}
    ${'a.b'}                  | ${false}
    ${'_.x'}                  | ${false}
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
    ${'a$b'}                  | ${false}
    ${'1_'}                   | ${false}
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
    ${'com.example.Draft@1'}     | ${true}
    ${'sys_x.Boop@1'}         | ${true}
    ${'a_b@1'}                | ${true}
    ${'_@1'}                  | ${true}
    ${'_sys.beep_x.Boop_@1'}  | ${true}
    ${''}                     | ${false}
    ${'Bytes'}                | ${false}
    ${'widget'}               | ${false}
    ${'quote'}                | ${false}
    ${'fid1'}                 | ${false}
    ${'sha256'}               | ${false}
    ${'sys.Boop'}             | ${false}
    ${'com.example.Draft'}       | ${false}
    ${'sys$x.Boop@1'}         | ${false}
    ${'By-tes@1'}             | ${false}
    ${'1Bytes@1'}             | ${false}
    ${'1_@1'}                 | ${false}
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
    ${'com.example.Draft'}       | ${null}
    ${'a.b'}                  | ${null}
    ${'sym.x@2'}              | ${null}
    ${'a_b'}                  | ${null}
    ${'_'}                    | ${null}
    ${'_.x_'}                 | ${null}
    ${'_x.y_@1'}              | ${null}
    ${''}                     | ${'name'}
    ${'1abc'}                 | ${'name'}
    ${'a..b'}                 | ${'name'}
    ${'.a'}                   | ${'name'}
    ${'a.'}                   | ${'name'}
    ${'a.1'}                  | ${'name'}
    ${'a.1_'}                 | ${'name'}
    ${'a$b'}                  | ${'name'}
    ${'x-y'}                  | ${'name'}
    ${'@1'}                   | ${'name'}
    ${'Abc@0'}                | ${'version'}
    ${'a.b@0'}                | ${'version'}
    ${'Abc@01'}               | ${'version'}
    ${'Abc@'}                 | ${'version'}
    ${'Abc@x'}                | ${'version'}
    ${'Abc@_1'}               | ${'version'}
    ${'Abc@1_0'}              | ${'version'}
    ${'a@1@2'}                | ${'version'}
    ${'a@1.b'}                | ${'version'}
  `('finds $flaw for $text', ({ text, flaw }) => {
    expect(TagSyntax.unquotedFlaw(text)).toBe(flaw);
    expect(TagSyntax.isUnquoted(text)).toBe(flaw === null);
  });
});

describe('isUnquotedPickleTag()', () => {
  test.each`
    text                      | expected
    ${'Tag@1'}                | ${true}
    ${'a.b.c@2'}              | ${true}
    ${'com.example.Draft@1'}     | ${true}
    ${'a.b'}                  | ${true}
    ${'com.example.Draft'}       | ${true}
    ${'_x@1'}                 | ${true}
    ${'_.x'}                  | ${true}
    ${'widget'}               | ${false}
    ${'_x'}                   | ${false}
    ${'_'}                    | ${false}
    ${'fid1'}                 | ${false}
    ${'a'.repeat(100)}        | ${false}
    ${'a..b'}                 | ${false}
    ${'Abc@0'}                | ${false}
    ${'Odd Tag'}              | ${false}
    ${''}                     | ${false}
  `('returns $expected for $text', ({ text, expected }) => {
    expect(TagSyntax.isUnquotedPickleTag(text)).toBe(expected);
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
    ${'a_b'}                     | ${true}
    ${'_'}                       | ${true}
    ${'_1'}                      | ${true}
    ${'__proto__'}               | ${true}
    ${'_x.y@1'}                  | ${true}
    ${''}                        | ${false}
    ${'a.b'}                     | ${false}
    ${'com.example.Draft'}          | ${false}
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
    ${'1_'}                      | ${false}
    ${'_x.y'}                    | ${false}
    ${'a$b'}                     | ${false}
    ${'x y'}                     | ${false}
    ${'10\n'}                    | ${false}
    ${'a\n'}                     | ${false}
  `('returns $expected for $text', ({ text, expected }) => {
    expect(TagSyntax.isUnquotedKey(text)).toBe(expected);
  });

  test('agrees with isTag() on every tag', () => {
    for (const text of
      ['a', 'Tag@1', 'a.b@1', 'a.b', 'a@0', '1a', '', '_', 'a_b.c_@1']) {
      expect(TagSyntax.isUnquotedKey(text)).toBe(TagSyntax.isTag(text));
    }
  });
});

describe('the size limits', () => {
  test('are ten components, 100 characters each, and a ten-digit version', () => {
    expect(TagSyntax.MAX_COMPONENTS).toBe(10);
    expect(IdentifierUtil.MAX_LENGTH).toBe(100);
    expect(TagSyntax.MAX_VERSION_DIGITS).toBe(10);
  });

  test.each`
    label                               | text                              | tag      | typeTag  | flaw         | key
    ${'ten components'}                 | ${`${parts(10)}@1`}               | ${true}  | ${true}  | ${null}      | ${true}
    ${'eleven components'}              | ${`${parts(11)}@1`}               | ${false} | ${false} | ${'name'}    | ${false}
    ${'ten unversioned components'}     | ${parts(10)}                      | ${false} | ${false} | ${null}      | ${false}
    ${'eleven unversioned components'}  | ${parts(11)}                      | ${false} | ${false} | ${'name'}    | ${false}
    ${'a 100-character name'}           | ${name(100)}                      | ${true}  | ${false} | ${null}      | ${true}
    ${'a 101-character name'}           | ${name(101)}                      | ${false} | ${false} | ${'name'}    | ${false}
    ${'a 100-character name with `_`'}  | ${`a${'_'.repeat(99)}`}           | ${true}  | ${false} | ${null}      | ${true}
    ${'a 101-character name with `_`'}  | ${`a${'_'.repeat(100)}`}          | ${false} | ${false} | ${'name'}    | ${false}
    ${'100 characters of `_`'}          | ${'_'.repeat(100)}                | ${true}  | ${false} | ${null}      | ${true}
    ${'101 characters of `_`'}          | ${'_'.repeat(101)}                | ${false} | ${false} | ${'name'}    | ${false}
    ${'a 100-character versioned name'} | ${`${name(100)}@1`}               | ${true}  | ${true}  | ${null}      | ${true}
    ${'a 101-character versioned name'} | ${`${name(101)}@1`}               | ${false} | ${false} | ${'name'}    | ${false}
    ${'a 100-character prefix'}         | ${`${name(100)}.b@1`}             | ${true}  | ${true}  | ${null}      | ${true}
    ${'a 101-character prefix'}         | ${`${name(101)}.b@1`}             | ${false} | ${false} | ${'name'}    | ${false}
    ${'a 100-character middle'}         | ${`a.${name(100)}.b`}             | ${false} | ${false} | ${null}      | ${false}
    ${'a 101-character middle'}         | ${`a.${name(101)}.b`}             | ${false} | ${false} | ${'name'}    | ${false}
    ${'a 300-character name'}           | ${name(300)}                      | ${false} | ${false} | ${'name'}    | ${false}
    ${'a 300-character prefix'}         | ${`${name(300)}.b@1`}             | ${false} | ${false} | ${'name'}    | ${false}
    ${'a ten-digit version'}            | ${'a@1234567890'}                 | ${true}  | ${true}  | ${null}      | ${true}
    ${'an eleven-digit version'}        | ${'a@12345678901'}                | ${false} | ${false} | ${'version'} | ${false}
    ${'a prefixed ten-digit version'}   | ${'a.b@9999999999'}               | ${true}  | ${true}  | ${null}      | ${true}
    ${'a prefixed eleven-digit one'}    | ${'a.b@99999999999'}              | ${false} | ${false} | ${'version'} | ${false}
    ${'a ten-digit leading zero'}       | ${'a@0123456789'}                 | ${false} | ${false} | ${'version'} | ${false}
    ${'every limit at once'}            | ${`${Array(10).fill(name(100)).join('.')}@1234567890`} | ${true} | ${true} | ${null} | ${true}
  `('sorts $label', ({ text, tag, typeTag, flaw, key }) => {
    expect(TagSyntax.isTag(text)).toBe(tag);
    expect(TagSyntax.isTypeTag(text)).toBe(typeTag);
    expect(TagSyntax.unquotedFlaw(text)).toBe(flaw);
    expect(TagSyntax.isUnquoted(text)).toBe(flaw === null);
    expect(TagSyntax.isUnquotedKey(text)).toBe(key);
  });

  test.each`
    text                           | length | expected
    ${`${name(98)}@1`}             | ${100} | ${true}
    ${`${name(99)}@1`}             | ${101} | ${true}
    ${`${name(100)}@1`}            | ${102} | ${true}
    ${`${name(101)}@1`}            | ${103} | ${false}
    ${`a.${name(98)}@1`}           | ${102} | ${true}
    ${`${parts(10)}.${name(78)}@1`} | ${100} | ${false}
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
    for (const text of [name(100), name(101), 'a1', '1a', 'a@1', 'a.b@1',
      '_', 'a_b', '_1', '1_', `_${name(99)}`, `_${name(100)}`]) {
      expect(IdentifierUtil.isIdentifier(text))
        .toBe(TagSyntax.isTag(text) && !/[.@]/.test(text));
    }
  });
});

describe('the hand scanner', () => {
  // Components and versions that the generated texts are built from: good
  // ones (`_` included, leading, trailing, doubled, and alone), and each kind
  // of flaw (an empty component, a leading digit, other ASCII, non-ASCII, a
  // space; an empty version, a leading zero, a non-digit, a second `@` or a
  // `.` after one).
  const COMPONENTS = [
    'a', 'Z', 'ab1', 'x9Y', 'a_b', '_', '_1', 'a__', '1a', '1_', '9', '',
    'a-b', 'é', 'aé', 'a b'
  ];
  const VERSIONS = [
    '', '@', '@0', '@1', '@9', '@01', '@10', '@99', '@123', '@999', '@1000',
    '@0123', '@1234', '@1a', '@a', '@1.2', '@1@2', '@-1', '@1 ', '@_1', '@1_'
  ];

  // A deterministic generator: Tommy Ettinger's `mulberry32` (CC0), with
  // bryc's JavaScript arithmetic (public domain, or MIT), as in the benchmark
  // documents (see `src/tester/README.md`).
  const randomFrom = (seed) => {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  // Every text the test checks.
  const texts = () => {
    const result = [];
    const add    = (components, version) => {
      result.push(`${components.join('.')}${version}`);
    };

    // Every combination of up to three components, with every version.
    for (const a of COMPONENTS) {
      for (const version of VERSIONS) {
        add([a], version);
        for (const b of COMPONENTS) {
          add([a, b], version);
          for (const c of COMPONENTS) {
            add([a, b, c], version);
          }
        }
      }
    }

    // Four to eleven components, each place varied in turn.
    for (let count = 4; count <= 11; count++) {
      for (let place = 0; place < count; place++) {
        for (const component of COMPONENTS) {
          for (const version of VERSIONS) {
            const components = Array(count).fill('b');
            components[place] = component;
            add(components, version);
          }
        }
      }
    }

    // Lengths on either side of the scanner's cutoff (49) and the limits
    // (100 for a component, ten version digits), with one or more
    // components and a version or not; the first or the last component
    // takes up the length.
    const lengths = [47, 48, 49, 50, 51, 52, 98, 99, 100, 101, 102, 103];
    for (const length of lengths) {
      for (const count of [1, 2, 4, 5, 10, 11]) {
        for (const version of ['', '@1', '@123', '@1234', '@1234567890',
          '@12345678901', '@0', '@']) {
          for (const padFirst of [false, true]) {
            const components = Array(count).fill('c');
            const pad        = length - (2 * count - 1) - version.length;
            if (pad < 0) {
              continue;
            }
            components[padFirst ? 0 : count - 1] = `c${'d'.repeat(pad)}`;
            add(components, version);
          }
        }
      }
    }

    // Whole numbers and number-like texts, the other half of a key.
    result.push('0', '00', '01', '1', '10', '-1', '+1', '1.0', '1e5', '0x1',
      '1'.repeat(49), '1'.repeat(50), '1'.repeat(300), '1a', '1@1', '', '1_0',
      '_1', '_');

    // Random texts over the syntax's alphabet and a few characters outside
    // it, weighted toward the alphabet.
    const random   = randomFrom(0x7a65);
    const alphabet = 'aaaZZZ000111999....@@@___-é ';
    for (let i = 0; i < 20_000; i++) {
      const length = Math.floor(random() * 16);
      let   text   = '';
      for (let j = 0; j < length; j++) {
        text += alphabet[Math.floor(random() * alphabet.length)];
      }
      result.push(text);
    }

    return result;
  };

  test('gives every predicate\'s result exactly as the regexes do', () => {
    const all        = texts();
    const mismatches = [];
    let   decided    = 0;

    for (const text of all) {
      const want = TagSyntax._testing_regexResults(text);
      const got  = {
        isTag:         TagSyntax.isTag(text),
        isTypeTag:     TagSyntax.isTypeTag(text),
        isUnquoted:    TagSyntax.isUnquoted(text),
        isUnquotedKey: TagSyntax.isUnquotedKey(text)
      };

      if ((got.isTag !== want.isTag) || (got.isTypeTag !== want.isTypeTag)
          || (got.isUnquoted !== want.isUnquoted)
          || (got.isUnquotedKey !== want.isUnquotedKey)
          || ((TagSyntax.unquotedFlaw(text) === null) !== want.isUnquoted)) {
        mismatches.push({ text, want, got });
      }

      if (TagSyntax._testing_scannerDecides(text)) {
        decided++;
      }
    }

    expect(mismatches).toEqual([]);

    // The scanner decides many of them itself, and the regexes many others
    // (more than half of them start with something other than a letter or
    // `_`): so the test covers both sides.
    expect(decided).toBeGreaterThan(all.length / 3);
    expect(decided).toBeLessThan(all.length - 1000);
  });

  test.each`
    text                         | decides
    ${'a'}                       | ${true}
    ${'_'}                       | ${true}
    ${'_a.b_@1'}                 | ${true}
    ${'a._'}                     | ${true}
    ${name(49)}                  | ${true}
    ${name(50)}                  | ${false}
    ${`${name(45)}@123`}         | ${true}
    ${`${name(44)}@1234`}        | ${false}
    ${`${name(41)}.b.c.d@1`}     | ${true}
    ${'a.b.c.d'}                 | ${true}
    ${'a.b.c.d.e'}               | ${false}
    ${'a.b.c.d@123'}             | ${true}
    ${'a@1234'}                  | ${false}
    ${'a..b'}                    | ${true}
    ${'a.1'}                     | ${true}
    ${'a-b'}                     | ${true}
    ${'_-b'}                     | ${true}
    ${'a@'}                      | ${true}
    ${'a@_'}                     | ${true}
    ${'a@0'}                     | ${true}
    ${'a@01234'}                 | ${true}
    ${'1'}                       | ${false}
    ${'1_'}                      | ${false}
    ${'.a'}                      | ${false}
    ${''}                        | ${false}
  `('decides $text itself: $decides', ({ text, decides }) => {
    expect(TagSyntax._testing_scannerDecides(text)).toBe(decides);
  });
});
