import { FlanText } from '@this/text-syntax';

/**
 * Code points which the form of a text could confuse: the halves of a surrogate
 * pair, the mark's own code point, a pair, and an ordinary character.
 */
const POINTS = [0x61, 0xd83d, 0xde00, 0xffff, 0x1f600];

/** @type {Array<Array<number>>} Every sequence of up to 5 of {@link POINTS}. */
const SEQUENCES = [[]];

for (let from = 0, length = 1; length <= 5; length++) {
  const end = SEQUENCES.length;

  for (; from < end; from++) {
    for (const point of POINTS) {
      SEQUENCES.push([...SEQUENCES[from], point]);
    }
  }
}

/**
 * Makes the text of code points, by the definition of the form.
 *
 * @param {Array<number>} points The code points.
 * @returns {string} The text.
 */
function textOf(points) {
  let result = '';

  for (let i = 0; i < points.length; i++) {
    result += String.fromCodePoint(points[i]);

    if ((points[i] >= 0xd800) && (points[i] <= 0xdbff)) {
      let next = i + 1;

      while (points[next] === 0xffff) {
        next++;
      }

      if ((points[next] >= 0xdc00) && (points[next] <= 0xdfff)) {
        result += '\uffff';
      }
    }
  }

  return result;
}

/**
 * Indicates whether code points have a split surrogate pair among them.
 *
 * @param {Array<number>} points The code points.
 * @returns {boolean} `true` iff so.
 */
function hasSplitPair(points) {
  return points.some((p, i) => (p === 0xd83d) && (points[i + 1] === 0xde00));
}

describe('FlanText', () => {
  test('has a form of its own for each text, and only a mark more in it', () => {
    const forms = new Set(SEQUENCES.map(textOf));

    expect(forms.size).toBe(SEQUENCES.length);
    expect(textOf([0xd83d, 0xde00])).toBe('\ud83d\uffff\ude00');
    expect(textOf([0xd83d, 0xffff, 0xde00])).toBe('\ud83d\uffff\uffff\ude00');
    expect(textOf([0xd83d, 0xffff, 0x61])).toBe('\ud83d\uffffa');
  });

  test('`.codePointsOf()` gives the code points', () => {
    for (const points of SEQUENCES) {
      expect(FlanText.codePointsOf(textOf(points)))
        .toStrictEqual(points.map((p) => String.fromCodePoint(p)));
    }
  });

  test('`.pointsOf()` and `.ofPoints()` are each other\'s inverse', () => {
    for (const points of SEQUENCES) {
      const text = textOf(points);

      expect(Array.from(FlanText.pointsOf(text))).toStrictEqual(points);
      expect(FlanText.ofPoints(Uint32Array.from(points))).toBe(text);
    }
  });

  test('`.cutAt()` finds where a text can be cut in two', () => {
    for (const points of SEQUENCES) {
      const text = textOf(points);

      for (let at = 0; at <= (text.length + 1); at++) {
        const cut   = FlanText.cutAt(text, at);
        const parts = [text.slice(0, cut), text.slice(cut)];

        // It goes no further than it has to, but for some `U+FFFF`s and what is
        // after them.
        expect(cut).toBeGreaterThanOrEqual(Math.min(at, text.length));
        expect(text.slice(at, cut)).toMatch(/^\uffff*[\udc00-\udfff]?$/);
        expect(parts.flatMap((part) => [...FlanText.pointsOf(part)]))
          .toStrictEqual(points);
        expect(FlanText.join(parts[0], parts[1])).toBe(text);
      }
    }
  });

  test('`.ofPoints()` takes any number of code points', () => {
    // Around the lengths at which it could go wrong to take them in pieces,
    // with a split pair at each place near the end of one.
    for (const length of [4094, 4095, 4096, 4097, 8192, 300000]) {
      for (const end of [[], [0xd83d, 0xde00], [0xd83d, 0xffff, 0xde00]]) {
        const points = [...new Array(length).fill(0x1f600), ...end, 0x61];
        const text   = textOf(points);

        expect(FlanText.ofPoints(Uint32Array.from(points)) === text).toBe(true);
        expect(FlanText.pointsOf(text).length).toBe(points.length);
      }
    }
  });

  test('`.compare()` orders by code point', () => {
    const some = SEQUENCES.filter((points) => (points.length <= 3));

    for (const a of some) {
      for (const b of some) {
        const at = a.findIndex((p, i) => (p !== b[i]));

        const expected = ((at === -1) || (at >= b.length))
          ? Math.sign(a.length - b.length)
          : Math.sign(a[at] - b[at]);

        const got = Math.sign(FlanText.compare(textOf(a), textOf(b)));

        expect({ a, b, order: got }).toStrictEqual({ a, b, order: expected });
      }
    }
  });

  test('`.firstOf()` takes code points, and leaves no mark behind', () => {
    for (const points of SEQUENCES) {
      const text = textOf(points);

      for (let count = 0; count <= (points.length + 1); count++) {
        expect(FlanText.firstOf(text, count))
          .toBe(textOf(points.slice(0, count)));
      }

      expect(FlanText.firstOf(text, Infinity)).toBe(text);
    }
  });

  test('`.fromUtf16()` and `.toUtf16ElseNull()` are each other\'s inverse', () => {
    for (const points of SEQUENCES) {
      const text = textOf(points);

      if (hasSplitPair(points)) {
        expect(FlanText.toUtf16ElseNull(text)).toBeNull();
      } else {
        const string = String.fromCodePoint(...points);

        expect(FlanText.toUtf16ElseNull(text)).toBe(string);
        expect(FlanText.fromUtf16(string)).toBe(text);
      }
    }
  });

  test('`.hasMark()` and `.hasSplitPair()` tell what a text has', () => {
    for (const points of SEQUENCES) {
      const text = textOf(points);

      expect(FlanText.hasMark(text))
        .toBe(text !== String.fromCodePoint(...points));
      expect(FlanText.hasSplitPair(text)).toBe(hasSplitPair(points));
    }
  });

  describe('.isWellFormed()', () => {
    test.each`
      text                | expected
      ${''}               | ${true}
      ${'abc \u{1f600}'}  | ${true}
      ${'\uffff\ud7ff'}   | ${true}
      ${'\ud83d'}         | ${false}
      ${'a\ude00b'}       | ${false}
      ${'\ude00\ud83d'}   | ${false}
      ${'\ud83d\ud83d\ude00'} | ${false}
    `('is $expected for the text $#', ({ text, expected }) => {
      expect(FlanText.isWellFormed(text)).toBe(expected);
    });
  });

  test('`.join()` does not look at a long text beside a short one', () => {
    // See the test like this one of `TextBuilder`.
    const text = 'x'.repeat(1000);
    const long = /** @type {*} */ ({
      length:     text.length,
      charCodeAt: () => {
        throw new Error('Looked at!');
      },
      toString:   () => text
    });

    for (const short of ['a', '\u6f22', '\u{1f600}', '\uffff', '\uffffa']) {
      expect(FlanText.join(long, short)).toBe(`${text}${short}`);
      expect(FlanText.join(short, long)).toBe(`${short}${text}`);
    }
  });

  test('`.join()` makes the text of the code points of both, wherever a text is cut', () => {
    for (const points of SEQUENCES) {
      for (let at = 0; at <= points.length; at++) {
        expect(FlanText.join(
          textOf(points.slice(0, at)), textOf(points.slice(at))))
          .toBe(textOf(points));
      }
    }
  });

  test('`.segmentsOf()` cuts a text at its marks, and gives nothing with one', () => {
    for (const points of SEQUENCES) {
      const text     = textOf(points);
      const segments = FlanText.segmentsOf(text);

      expect(segments.reduce((a, b) => FlanText.join(a, b))).toBe(text);
      expect(segments.some((s) => FlanText.hasMark(s))).toBe(false);
      expect(segments.flatMap((s) => [...s]))
        .toStrictEqual(points.map((p) => String.fromCodePoint(p)));
    }
  });
});
