import { StandardQuantUnit } from '@this/standard-instances';

describe('StandardQuantUnit', () => {
  test('describes the four units, each with its FVJ1 tag and tag byte', () => {
    expect(StandardQuantUnit.ALL.map((d) => [d.unit, d.fvj1Tag, d.hashTagByte]))
      .toStrictEqual([
        ['epochNsec', 'EpochNsec@1', 0x27],
        ['epochDay', 'EpochDay@1', 0x28],
        ['durationNsec', 'DurationNsec@1', 0x2e],
        ['durationDay', 'DurationDay@1', 0x2f]
      ]);
    expect(Object.isFrozen(StandardQuantUnit.ALL)).toBe(true);

    for (const d of StandardQuantUnit.ALL) {
      expect(StandardQuantUnit.forUnit(d.unit)).toBe(d);
      expect(StandardQuantUnit.forFvj1Tag(d.fvj1Tag)).toBe(d);
      expect(Object.isFrozen(d)).toBe(true);
    }
  });

  test.each`
    text
    ${'EpochDay@1'}
    ${'epochDay@1'}
    ${'EpochDay'}
    ${'durationNsec@1'}
    ${'x.epochDay'}
    ${'KeyPair@1'}
    ${''}
  `('finds no unit `$text`', ({ text }) => {
    expect(StandardQuantUnit.forUnit(text)).toBeNull();
  });

  test.each`
    text
    ${'epochDay'}
    ${'EpochDay@2'}
    ${'EpochDay'}
    ${'x.EpochDay@1'}
    ${'KeyPair@1'}
    ${''}
  `('finds no FVJ1 tag `$text`', ({ text }) => {
    expect(StandardQuantUnit.forFvj1Tag(text)).toBeNull();
  });
});
