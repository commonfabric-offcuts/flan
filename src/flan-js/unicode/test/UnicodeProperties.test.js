import { UnicodeProperties } from '@this/unicode';

describe('of()', () => {
  test.each`
    codePoint    | gc      | ea      | hst                 | gcb                     | incb
    ${0x00}      | ${'Cc'} | ${'N'}  | ${'Not_Applicable'} | ${'Control'}            | ${'None'}
    ${0x0a}      | ${'Cc'} | ${'N'}  | ${'Not_Applicable'} | ${'LF'}                 | ${'None'}
    ${0x20}      | ${'Zs'} | ${'Na'} | ${'Not_Applicable'} | ${'Other'}              | ${'None'}
    ${0x41}      | ${'Lu'} | ${'Na'} | ${'Not_Applicable'} | ${'Other'}              | ${'None'}
    ${0xa9}      | ${'So'} | ${'N'}  | ${'Not_Applicable'} | ${'Other'}              | ${'None'}
    ${0x301}     | ${'Mn'} | ${'A'}  | ${'Not_Applicable'} | ${'Extend'}             | ${'Extend'}
    ${0x378}     | ${'Cn'} | ${'N'}  | ${'Not_Applicable'} | ${'Other'}              | ${'None'}
    ${0x3b1}     | ${'Ll'} | ${'A'}  | ${'Not_Applicable'} | ${'Other'}              | ${'None'}
    ${0x915}     | ${'Lo'} | ${'N'}  | ${'Not_Applicable'} | ${'Other'}              | ${'Consonant'}
    ${0x93f}     | ${'Mc'} | ${'N'}  | ${'Not_Applicable'} | ${'SpacingMark'}        | ${'None'}
    ${0x94d}     | ${'Mn'} | ${'N'}  | ${'Not_Applicable'} | ${'Extend'}             | ${'Linker'}
    ${0xd4e}     | ${'Lo'} | ${'N'}  | ${'Not_Applicable'} | ${'Prepend'}            | ${'None'}
    ${0x1100}    | ${'Lo'} | ${'W'}  | ${'L'}              | ${'L'}                  | ${'None'}
    ${0x1161}    | ${'Lo'} | ${'N'}  | ${'V'}              | ${'V'}                  | ${'None'}
    ${0x11a8}    | ${'Lo'} | ${'N'}  | ${'T'}              | ${'T'}                  | ${'None'}
    ${0x200d}    | ${'Cf'} | ${'N'}  | ${'Not_Applicable'} | ${'ZWJ'}                | ${'Extend'}
    ${0x2028}    | ${'Zl'} | ${'N'}  | ${'Not_Applicable'} | ${'Control'}            | ${'None'}
    ${0x6f22}    | ${'Lo'} | ${'W'}  | ${'Not_Applicable'} | ${'Other'}              | ${'None'}
    ${0xac00}    | ${'Lo'} | ${'W'}  | ${'LV'}             | ${'LV'}                 | ${'None'}
    ${0xac01}    | ${'Lo'} | ${'W'}  | ${'LVT'}            | ${'LVT'}                | ${'None'}
    ${0xd800}    | ${'Cs'} | ${'N'}  | ${'Not_Applicable'} | ${'Other'}              | ${'None'}
    ${0xe000}    | ${'Co'} | ${'A'}  | ${'Not_Applicable'} | ${'Other'}              | ${'None'}
    ${0xff21}    | ${'Lu'} | ${'F'}  | ${'Not_Applicable'} | ${'Other'}              | ${'None'}
    ${0xff71}    | ${'Lo'} | ${'H'}  | ${'Not_Applicable'} | ${'Other'}              | ${'None'}
    ${0x16d63}   | ${'Lo'} | ${'N'}  | ${'Not_Applicable'} | ${'V'}                  | ${'None'}
    ${0x1f1e6}   | ${'So'} | ${'N'}  | ${'Not_Applicable'} | ${'Regional_Indicator'} | ${'None'}
    ${0x10ffff}  | ${'Cn'} | ${'N'}  | ${'Not_Applicable'} | ${'Other'}              | ${'None'}
  `('gets the properties of $codePoint', ({ codePoint, gc, ea, hst, gcb, incb }) => {
    const props = UnicodeProperties.of(codePoint);

    expect(props.generalCategory).toBe(gc);
    expect(props.eastAsianWidth).toBe(ea);
    expect(props.hangulSyllableType).toBe(hst);
    expect(props.graphemeClusterBreak).toBe(gcb);
    expect(props.indicConjunctBreak).toBe(incb);
  });

  test.each`
    codePoint    | ignorable | prepended | emoji    | modifier | base     | pictographic
    ${0x23}      | ${false}  | ${false}  | ${true}  | ${false} | ${false} | ${false}
    ${0x41}      | ${false}  | ${false}  | ${false} | ${false} | ${false} | ${false}
    ${0xa9}      | ${false}  | ${false}  | ${true}  | ${false} | ${false} | ${true}
    ${0xad}      | ${true}   | ${false}  | ${false} | ${false} | ${false} | ${false}
    ${0x600}     | ${false}  | ${true}   | ${false} | ${false} | ${false} | ${false}
    ${0x3164}    | ${true}   | ${false}  | ${false} | ${false} | ${false} | ${false}
    ${0x1f1e6}   | ${false}  | ${false}  | ${true}  | ${false} | ${false} | ${false}
    ${0x1f3fb}   | ${false}  | ${false}  | ${true}  | ${true}  | ${false} | ${false}
    ${0x1f44d}   | ${false}  | ${false}  | ${true}  | ${false} | ${true}  | ${true}
    ${0x1f600}   | ${false}  | ${false}  | ${true}  | ${false} | ${false} | ${true}
    ${0x1faff}   | ${false}  | ${false}  | ${false} | ${false} | ${false} | ${true}
  `('gets what $codePoint is', ({ codePoint, ignorable, prepended, emoji, modifier, base, pictographic }) => {
    const props = UnicodeProperties.of(codePoint);

    expect(props.isDefaultIgnorable).toBe(ignorable);
    expect(props.isPrependedConcatenationMark).toBe(prepended);
    expect(props.isEmoji).toBe(emoji);
    expect(props.isEmojiModifier).toBe(modifier);
    expect(props.isEmojiModifierBase).toBe(base);
    expect(props.isExtendedPictographic).toBe(pictographic);
  });

  test('has the version of Unicode which the release provides', () => {
    // `U+0558` is unassigned before Unicode 18.0.
    expect(UnicodeProperties.of(0x558).generalCategory).toBe('Lm');
  });

  test('gets the properties of every code point', () => {
    const categories = new Map();

    for (let codePoint = 0; codePoint <= 0x10ffff; codePoint++) {
      const { generalCategory: gc } = UnicodeProperties.of(codePoint);
      categories.set(gc, (categories.get(gc) ?? 0) + 1);
    }

    // Unicode's stability policy fixes these two.
    expect(categories.get('Cc')).toBe(65);
    expect(categories.get('Cs')).toBe(2048);
    expect(categories.size).toBe(30);
  });
});
