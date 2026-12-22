import { UnicodeDataFile } from 'flan-tester/unicode/UnicodeDataFile.js';

/**
 * Gets the runs of equal elements of an array.
 *
 * @param {Array<*>} array The array.
 * @returns {Array<[number, *]>} The index of the start of each, and the
 *   element.
 */
function runsOf(array) {
  return [...array.entries()]
    .filter(([i, v]) => (i === 0) || (v !== array[i - 1]));
}

describe('valuesOf()', () => {
  test('gets the values of a file of one property', () => {
    const file = new UnicodeDataFile(
      '# Florp-1.0.0.txt\n'
      + '#\n'
      + '# @missing: 0000..10FFFF; None\n'
      + '# @missing: 0100..01FF; Maybe\n'
      + '\n'
      + '0041          ; Yes # Lu       LATIN CAPITAL LETTER A\n'
      + '0180..0183    ; No  # [4]\n'
      + '10FFFF        ; Yes\n');

    expect(runsOf(file.valuesOf())).toStrictEqual([
      [0, 'None'], [0x41, 'Yes'], [0x42, 'None'], [0x100, 'Maybe'],
      [0x180, 'No'], [0x184, 'Maybe'], [0x200, 'None'], [0x10ffff, 'Yes']
    ]);
  });

  test('gets the values of one property of several', () => {
    const file = new UnicodeDataFile(
      '# @missing: 0000..10FFFF; Florp; None\n'
      + '0000..000F ; Like\n'
      + '0004..0005 ; Florp; Big\n'
      + '0006       ; Other; Big\n');

    expect(runsOf(file.valuesOf('Florp')))
      .toStrictEqual([[0, 'None'], [4, 'Big'], [6, 'None']]);
  });

  test('throws if a code point has no value', () => {
    const file = new UnicodeDataFile('0000..0040; Yes\n0042..10FFFF; No\n');

    expect(() => file.valuesOf()).toThrow('No value for the code point: 41');
  });

  test('throws given a malformed range', () => {
    const file = new UnicodeDataFile('0000...10FFFF; Yes\n');

    expect(() => file.valuesOf()).toThrow('0000...10FFFF');
  });
});

describe('flagsOf()', () => {
  const file = new UnicodeDataFile('0000..0002; A\n0001; B\n0005; A\n');

  test('gets which code points have a property', () => {
    expect(runsOf(file.flagsOf('A'))).toStrictEqual(
      [[0, true], [3, false], [5, true], [6, false]]);
    expect(runsOf(file.flagsOf('B')))
      .toStrictEqual([[0, false], [1, true], [2, false]]);
  });

  test('throws given a property which no code point has', () => {
    expect(() => file.flagsOf('C')).toThrow('C');
  });
});

describe('sequences()', () => {
  test('gets each sequence, and each code point of a range', () => {
    const file = new UnicodeDataFile(
      '231A..231B ; Basic ; watch..hourglass # E0.6\n'
      + '00A9 FE0F ; Basic ; copyright # E0.6\n'
      + '0023 FE0F 20E3 ; Keycap ; keycap: \\x{23} # E0.6\n');

    expect(file.sequences())
      .toStrictEqual(['\u231a', '\u231b', '\u00a9\ufe0f', '#\ufe0f\u20e3']);
  });
});

describe('graphemeBreakTestsIn()', () => {
  test('gets the clusters of each test', () => {
    const text = '# A comment\n#\n'
      + '÷ 0061 ÷ 0062 ÷\t#  ÷ [1.0] A (Other) ÷ [2.0]\n'
      + '÷ 0061 × 0308 × 1F1E6 ÷ 000D × 000A ÷\t# × ÷\n# EOF\n';

    expect(UnicodeDataFile.graphemeBreakTestsIn(text))
      .toStrictEqual([['a', 'b'], ['a\u0308\u{1f1e6}', '\r\n']]);
  });
});
