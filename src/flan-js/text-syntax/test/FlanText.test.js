import { FlanText } from '@this/text-syntax';

describe('FlanText', () => {
  /**
   * Texts whose joins could go wrong: empty, ordinary, a surrogate pair, each
   * half of one, and text with a half at an end.
   */
  const TEXTS = [
    '', 'a', 'xyz', '\u{1f600}', '\ud83d', '\ude00', 'a\ud83d', '\ude00b',
    '\uffff', '\ude00\ud83d'
  ];

  /**
   * Gets the code points of a text.
   *
   * @param {string} text The text.
   * @returns {Array<number|undefined>} The code points.
   */
  const pointsOf = (text) => [...text].map((c) => c.codePointAt(0));

  describe('.join()', () => {
    test.each`
      first         | second      | expected
      ${''}         | ${''}       | ${[]}
      ${'a'}        | ${''}       | ${[0x61]}
      ${'a'}        | ${'b'}      | ${[0x61, 0x62]}
      ${'\ud83d'}   | ${'\ude00'} | ${[0x1f600]}
      ${'a\ud83d'}  | ${'\ude00b'} | ${[0x61, 0x1f600, 0x62]}
      ${'\ude00'}   | ${'\ud83d'} | ${[0xde00, 0xd83d]}
      ${'\ud83d'}   | ${'\ud83e'} | ${[0xd83d, 0xd83e]}
      ${'\ud83d'}   | ${'x'}      | ${[0xd83d, 0x78]}
    `('makes the code points $expected', ({ first, second, expected }) => {
      expect(pointsOf(FlanText.join(first, second))).toStrictEqual(expected);
    });

    test('is associative', () => {
      for (const a of TEXTS) {
        for (const b of TEXTS) {
          for (const c of TEXTS) {
            expect(FlanText.join(FlanText.join(a, b), c))
              .toBe(FlanText.join(a, FlanText.join(b, c)));
          }
        }
      }
    });
  });

  describe('.joinAll()', () => {
    test('is the empty text for no texts', () => {
      expect(FlanText.joinAll([])).toBe('');
    });

    test('makes what `join()` makes of the texts, one after another', () => {
      for (const a of TEXTS) {
        for (const b of TEXTS) {
          for (const c of TEXTS) {
            expect(FlanText.joinAll([a, b, c]))
              .toBe(FlanText.join(FlanText.join(a, b), c));
          }
        }
      }
    });
  });
});
