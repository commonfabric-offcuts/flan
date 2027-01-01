/* global TextEncoder */

import { Fval1Parser } from '@this/codec-fval1';
import { FlanArgError, FlanSyntaxError } from '@this/error';
import { Utf8, Utf8Problem } from '@this/util';

import { HostUtf8Encoder } from '#p/HostUtf8Encoder';
import { PortableUtf8Encoder } from '#p/PortableUtf8Encoder';

const bytes = (...values) => new Uint8Array(values);

describe('Utf8.decode()', () => {
  test.each`
    label                    | input                                          | expected
    ${'empty'}               | ${bytes()}                                     | ${''}
    ${'ASCII'}               | ${bytes(0x61, 0x62, 0x0a, 0x7f)}               | ${'ab\n\x7f'}
    ${'two-byte'}            | ${bytes(0xc3, 0xa9)}                           | ${'é'}
    ${'three-byte'}          | ${bytes(0xe2, 0x82, 0xac)}                     | ${'€'}
    ${'three-byte, high'}    | ${bytes(0xef, 0xbf, 0xbf)}                     | ${'￿'}
    ${'four-byte'}           | ${bytes(0xf0, 0x9f, 0x8e, 0x89)}               | ${'\u{1f389}'}
    ${'four-byte, maximum'}  | ${bytes(0xf4, 0x8f, 0xbf, 0xbf)}               | ${'\u{10ffff}'}
    ${'mixed'}               | ${bytes(0x61, 0xc3, 0xa9, 0xf0, 0x9f, 0x8e, 0x89, 0x62)} | ${'aé\u{1f389}b'}
    ${'byte order mark'}     | ${bytes(0xef, 0xbb, 0xbf, 0x31)}               | ${'﻿1'}
  `('decodes $label', ({ input, expected }) => {
    expect(Utf8.decode(input)).toBe(expected);
    expect(Utf8.problemOf(input)).toBeNull();
  });

  test('decodes a long text in one piece', () => {
    const text  = 'xé\u{1f389}'.repeat(5000);
    const input = new TextEncoder().encode(text);

    expect(Utf8.decode(input)).toBe(text);
  });

  test('throws an argument error for a non-array', () => {
    // @ts-expect-error: a string for a `Uint8Array`, on purpose
    expect(() => Utf8.decode('abc')).toThrow(FlanArgError);
    // @ts-expect-error: an array of numbers for a `Uint8Array`, on purpose
    expect(() => Utf8.problemOf([0x61])).toThrow(FlanArgError);
  });

  test('throws an argument error for a non-string path', () => {
    // @ts-expect-error: a number for a string, on purpose
    expect(() => Utf8.decode(bytes(0x61), 5)).toThrow(FlanArgError);
  });
});

describe('invalid UTF-8', () => {
  test.each`
    label                           | input                                   | offset | line | column
    ${'stray continuation byte'}    | ${bytes(0x61, 0x80)}                    | ${1}   | ${1} | ${2}
    ${'invalid lead byte'}          | ${bytes(0xff)}                          | ${0}   | ${1} | ${1}
    ${'overlong two-byte'}          | ${bytes(0xc0, 0x80)}                    | ${0}   | ${1} | ${1}
    ${'overlong three-byte'}        | ${bytes(0xe0, 0x80, 0x80)}              | ${0}   | ${1} | ${1}
    ${'overlong four-byte'}         | ${bytes(0xf0, 0x80, 0x80, 0x80)}        | ${0}   | ${1} | ${1}
    ${'surrogate code point'}       | ${bytes(0xed, 0xa0, 0x80)}              | ${0}   | ${1} | ${1}
    ${'past U+10FFFF'}              | ${bytes(0xf4, 0x90, 0x80, 0x80)}        | ${0}   | ${1} | ${1}
    ${'five-byte form'}             | ${bytes(0xf8, 0x88, 0x80, 0x80, 0x80)}  | ${0}   | ${1} | ${1}
    ${'truncated two-byte'}         | ${bytes(0x61, 0xc3)}                    | ${1}   | ${1} | ${2}
    ${'truncated four-byte'}        | ${bytes(0xf0, 0x9f, 0x8e)}              | ${0}   | ${1} | ${1}
    ${'bad continuation'}           | ${bytes(0xe2, 0x82, 0x41)}              | ${0}   | ${1} | ${1}
    ${'after a newline'}            | ${bytes(0x61, 0x0a, 0x62, 0x63, 0xff)}  | ${4}   | ${2} | ${3}
    ${'after a carriage return'}    | ${bytes(0x31, 0x0d, 0xff)}              | ${2}   | ${2} | ${1}
    ${'after a newline and a CR'}   | ${bytes(0x31, 0x0a, 0x0d, 0xff)}        | ${3}   | ${3} | ${1}
    ${'after two CRs'}              | ${bytes(0x31, 0x0d, 0x0d, 0x62, 0xff)}  | ${4}   | ${3} | ${2}
    ${'after a CR LF, one break'}   | ${bytes(0x31, 0x0d, 0x0a, 0x62, 0xff)}  | ${4}   | ${2} | ${2}
    ${'after an astral character'}  | ${bytes(0xf0, 0x9f, 0x8e, 0x89, 0x80)}  | ${4}   | ${1} | ${2}
    ${'after a two-byte character'} | ${bytes(0xc3, 0xa9, 0x0a, 0xc3)}        | ${3}   | ${2} | ${1}
  `('$label: byte $offset at $line:$column', ({ input, offset, line, column }) => {
    const problem = Utf8.problemOf(input);

    expect(problem).toBeInstanceOf(Utf8Problem);
    expect(problem?.offset).toBe(offset);
    expect(problem?.line).toBe(line);
    expect(problem?.column).toBe(column);
    expect(Object.isFrozen(problem)).toBe(true);

    expect(() => Utf8.decode(input)).toThrow(FlanSyntaxError);
    expect(() => Utf8.decode(input)).toThrow(
      `${line}:${column}: Invalid UTF-8 byte sequence at byte ${offset}.`);
    expect(() => Utf8.decode(input, 'in.txt')).toThrow(
      `in.txt:${line}:${column}: Invalid UTF-8 byte sequence at byte ${offset}.`);
  });

  test('locates an invalid sequence deep in a long text of every kind of line break', () => {
    // 30,000 lines of `abé`, ending in `\n`, `\r\n`, and `\r` in turn, then
    // `xy` and the invalid byte, at line 30,001, column 3.
    const breaks = ['\n', '\r\n', '\r'];
    const lines  = [];

    for (let i = 0; i < 30_000; i++) {
      lines.push(`ab\u00e9${breaks[i % 3]}`);
    }

    const head  = new TextEncoder().encode(`${lines.join('')}xy`);
    const input = new Uint8Array([...head, 0xff]);

    expect(() => Utf8.decode(input, 'f')).toThrow(
      `f:30001:3: Invalid UTF-8 byte sequence at byte ${head.length}.`);
    expect(Utf8.problemOf(input)?.line).toBe(30_001);
    expect(Utf8.problemOf(input)?.column).toBe(3);
  });

  test('the error carries its location as data', () => {
    let caught = null;

    try {
      Utf8.decode(bytes(0x0a, 0x0a, 0x61, 0x80), 'f');
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(FlanSyntaxError);
    expect(caught.path).toBe('f');
    expect(caught.line).toBe(3);
    expect(caught.column).toBe(2);
  });
});

describe('Utf8Problem', () => {
  test('throws an argument error for a negative or non-integer part', () => {
    expect(() => new Utf8Problem(-1, 1, 1)).toThrow(FlanArgError);
    expect(() => new Utf8Problem(0, 1.5, 1)).toThrow(FlanArgError);
    // @ts-expect-error: a string for a number, on purpose
    expect(() => new Utf8Problem(0, 1, 'x')).toThrow(FlanArgError);
  });
});

describe('a byte order mark', () => {
  test('decodes to U+FEFF, which is then a syntax error in FVAL', () => {
    const text = Utf8.decode(bytes(0xef, 0xbb, 0xbf, 0x31));

    expect(() => Fval1Parser.parseOne(text))
      .toThrow('1:1: Unexpected character: `\\u{feff}`.');
  });
});

describe('Utf8.encode()', () => {
  test.each`
    text                | expected
    ${''}               | ${[]}
    ${'a'}              | ${[0x61]}
    ${'\u0000'}         | ${[0x00]}
    ${'\u007f'}         | ${[0x7f]}
    ${'\u0080'}         | ${[0xc2, 0x80]}
    ${'é'}         | ${[0xc3, 0xa9]}
    ${'߿'}         | ${[0xdf, 0xbf]}
    ${'ࠀ'}         | ${[0xe0, 0xa0, 0x80]}
    ${'€'}         | ${[0xe2, 0x82, 0xac]}
    ${'￿'}         | ${[0xef, 0xbf, 0xbf]}
    ${'\u{10000}'}      | ${[0xf0, 0x90, 0x80, 0x80]}
    ${'\u{1f600}'}      | ${[0xf0, 0x9f, 0x98, 0x80]}
    ${'\u{10ffff}'}     | ${[0xf4, 0x8f, 0xbf, 0xbf]}
    ${'hé\u{1f600}'} | ${[0x68, 0xc3, 0xa9, 0xf0, 0x9f, 0x98, 0x80]}
  `('encodes $text', ({ text, expected }) => {
    const got = Utf8.encode(text);

    expect(got).toBeInstanceOf(Uint8Array);
    expect([...got]).toStrictEqual(expected);
  });

  test('agrees with `TextEncoder` on well-formed text', () => {
    const text = 'The quick brown \u{1f98a} jumps over the lazy \u{1f415}: ¿é?';

    expect([...Utf8.encode(text)])
      .toStrictEqual([...new TextEncoder().encode(text)]);
  });

  test('encodes an unpaired surrogate as its own three bytes (WTF-8)', () => {
    expect([...Utf8.encode('\ud800')]).toStrictEqual([0xed, 0xa0, 0x80]);
    expect([...Utf8.encode('\udfff')]).toStrictEqual([0xed, 0xbf, 0xbf]);
    expect([...Utf8.encode('a\udc00b')]).toStrictEqual([0x61, 0xed, 0xb0, 0x80, 0x62]);
    expect([...Utf8.encode('􏿿')]).toStrictEqual([0xf4, 0x8f, 0xbf, 0xbf]);
  });

  test('throws an argument error for a non-string', () => {
    // @ts-expect-error: bytes for a string, on purpose
    expect(() => Utf8.encode(bytes(0x61))).toThrow(FlanArgError);
  });
});

/**
 * Encodes text as WTF-8 by the definition, a code point at a time: the
 * reference the encoders are checked against.
 *
 * @param {string} text The text.
 * @returns {Array<number>} The bytes.
 */
function referenceEncode(text) {
  const result = [];

  // `for...of` yields each code point, an unpaired surrogate as its own.
  for (const char of text) {
    const cp = char.codePointAt(0) ?? 0;

    if (cp < 0x80) {
      result.push(cp);
    } else if (cp < 0x800) {
      result.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      result.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f));
    } else {
      result.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    }
  }

  return result;
}

/**
 * Indicates whether text has an unpaired surrogate, by the definition: the
 * reference for `isWellFormed()`.
 *
 * @param {string} text The text.
 * @returns {boolean} Whether `text` is well-formed.
 */
function referenceIsWellFormed(text) {
  for (const char of text) {
    const cp = char.codePointAt(0) ?? 0;

    if ((cp >= 0xd800) && (cp <= 0xdfff)) {
      return false;
    }
  }

  return true;
}

/**
 * Makes seeded pseudo-random text from pieces chosen to cover every
 * encoded length and every way a surrogate can be paired or not.
 *
 * @param {number} seed The seed.
 * @param {number} count How many pieces.
 * @returns {string} The text.
 */
function randomText(seed, count) {
  const pieces = [
    'a', 'z', '~', '\u0000', '\u007f', '\u0080', 'é', '\u07ff', '\u0800',
    '€', '\ud7ff', '\ue000', '\uffff', '\u{10000}', '\u{1f600}',
    '\u{10ffff}', '\ud800', '\udbff', '\udc00', '\udfff'
  ];
  let state  = seed;
  let result = '';

  for (let i = 0; i < count; i++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    result += pieces[(state >>> 0) % pieces.length];
  }

  return result;
}

/**
 * @type {Array<string>} Texts every encoder is checked on: the edge cases,
 * then seeded random ones of many lengths, some well-formed only by chance.
 */
const ENCODER_TEXTS = [
  '', 'a', '\ud800', '\udc00', '\ud800\udc00', '\udc00\ud800', 'a\ud800',
  '\ud800a', '\ud800\ud800\udc00', '\ud800\ue000', 'x'.repeat(1000),
  `${'é'.repeat(500)}\ud800`, `\udfff${'\u{1f600}'.repeat(500)}`,
  ...Array.from({ length: 200 }, (_unused, i) => randomText(i + 1, i % 70)),
  ...Array.from({ length: 5 }, (_unused, i) => randomText(i + 999, 5000))
];

/**
 * @type {Array<{ name: string,
 *   encoder: { encode: (text: string) => Uint8Array } }>} The encoders to
 *   check: the portable one, and the host's where it is
 *   available.
 */
const ENCODERS = [
  { name: 'portable', encoder: PortableUtf8Encoder },
  ...(HostUtf8Encoder.isAvailable
    ? [{ name: 'host', encoder: HostUtf8Encoder }]
    : [])
];

describe.each(ENCODERS)('the $name UTF-8 encoder', ({ encoder }) => {
  test('encodes as the reference does', () => {
    for (const text of ENCODER_TEXTS) {
      const got = encoder.encode(text);

      expect(Object.getPrototypeOf(got)).toBe(Uint8Array.prototype);
      expect([...got]).toStrictEqual(referenceEncode(text));
    }
  });
});

describe('the portable UTF-8 encoder', () => {
  test('checks well-formedness as the reference does', () => {
    for (const text of ENCODER_TEXTS) {
      expect(PortableUtf8Encoder.isWellFormed(text))
        .toBe(referenceIsWellFormed(text));
    }
  });

  test('agrees with the host\'s check, where there is one', () => {
    const isWellFormed = String.prototype['isWellFormed'];

    if (typeof isWellFormed === 'function') {
      for (const text of ENCODER_TEXTS) {
        expect(PortableUtf8Encoder.isWellFormed(text))
          .toBe(isWellFormed.call(text));
      }
    }
  });
});

describe('Utf8.lengthOf()', () => {
  test('counts the bytes of well-formed text, as the portable count does', () => {
    const wellFormed = ENCODER_TEXTS.filter(referenceIsWellFormed);

    expect(wellFormed.length).not.toBe(0);

    for (const text of wellFormed) {
      const want = referenceEncode(text).length;

      expect(Utf8.lengthOf(text)).toBe(want);
      expect(PortableUtf8Encoder.lengthOf(text)).toBe(want);
    }
  });
});

describe('Utf8.prefixLengthOf()', () => {
  test.each`
    label           | char
    ${'one-byte'}   | ${'a'}
    ${'two-byte'}   | ${'é'}
    ${'three-byte'} | ${'\u{6f22}'}
    ${'four-byte'}  | ${'\u{1f600}'}
    ${'mixed'}      | ${'a\u{1f600}é\u{6f22}\u{1f601}'}
  `('finds the most of $label text which fits', ({ char }) => {
    const text  = char.repeat(30);
    const total = referenceEncode(text).length;

    for (let max = 0; max <= total + 2; max++) {
      let want  = 0;
      let count = 0;

      for (const c of text) {
        count += referenceEncode(c).length;

        if (count > max) {
          break;
        }

        want += c.length;
      }

      expect(Utf8.prefixLengthOf(text, max)).toBe(want);
    }
  });

  test('takes text which ends with half of a pair, past what fits', () => {
    expect(Utf8.prefixLengthOf('abc\ud83d', 4)).toBe(3);
    expect(Utf8.prefixLengthOf('\u{1f600}ab\ud83d', 5)).toBe(3);
  });
});

describe('Utf8.encodeInto()', () => {
  test('writes what `encode()` does, within the given range only', () => {
    for (const text of ENCODER_TEXTS) {
      const want   = referenceEncode(text);
      const target = new Uint8Array(want.length + 10).fill(0xaa);

      expect(Utf8.encodeInto(text, target, 3, want.length + 3))
        .toBe(want.length);
      expect([...target.subarray(3, want.length + 3)]).toStrictEqual(want);
      expect([...target.subarray(0, 3)]).toStrictEqual([0xaa, 0xaa, 0xaa]);
      expect([...target.subarray(want.length + 3)])
        .toStrictEqual(Array(7).fill(0xaa));
    }
  });

  test('reports text which does not fit, writing nothing past the range', () => {
    for (const text of ENCODER_TEXTS.filter((t) => t !== '')) {
      const want   = referenceEncode(text);
      const target = new Uint8Array(want.length + 10).fill(0xaa);

      expect(Utf8.encodeInto(text, target, 2, want.length + 1)).toBe(-1);
      expect([...target.subarray(want.length + 1)])
        .toStrictEqual(Array(9).fill(0xaa));
    }
  });

  test('fits each encoded length exactly', () => {
    for (const text of ['a', 'é', '€', '\ud800', '\u{1f600}']) {
      const length = referenceEncode(text).length;
      const target = new Uint8Array(8);

      expect(Utf8.encodeInto(text, target, 4, 4 + length)).toBe(length);
      expect(Utf8.encodeInto(text, target, 4, 3 + length)).toBe(-1);
    }

    expect(Utf8.encodeInto('', new Uint8Array(0), 0, 0)).toBe(0);
  });

  test.each`
    label                 | text           | target
    ${'non-string text'}  | ${bytes(0x61)} | ${new Uint8Array(4)}
    ${'non-array target'} | ${'a'}         | ${[0, 0, 0, 0]}
  `('throws an argument error for a $label', ({ text, target }) => {
    expect(() => Utf8.encodeInto(text, target, 0, 4))
      .toThrow(FlanArgError);
  });
});
