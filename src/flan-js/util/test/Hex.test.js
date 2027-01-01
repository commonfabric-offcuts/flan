import { FlanRuntimeError } from '@this/error';
import { Hex, StringUtil } from '@this/util';

import { HostByteCodec } from '#p/HostByteCodec';
import { PortableByteCodec } from '#p/PortableByteCodec';

/**
 * Encodes bytes as lowercase hex the plain way, as the reference that the
 * codecs are checked against.
 *
 * @param {Uint8Array} bytes The bytes.
 * @returns {string} The text.
 */
function referenceEncode(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Decodes hex digits, either case, the plain way.
 *
 * @param {string} text The text.
 * @returns {?Array<number>} The bytes, or `null` if `text` is not an even
 *   number of hex digits.
 */
function referenceDecode(text) {
  if (!/^(?:[0-9a-fA-F]{2})*$/.test(text)) {
    return null;
  }

  const result = [];

  for (let i = 0; i < text.length; i += 2) {
    result.push(parseInt(text.slice(i, i + 2), 16));
  }

  return result;
}

/**
 * Makes a deterministic pseudo-random number generator: Tommy Ettinger's
 * `mulberry32` (CC0), with bryc's JavaScript arithmetic (public domain, or
 * MIT), as in the benchmark documents (see `src/tester/README.md`).
 *
 * @param {number} seed The seed.
 * @returns {() => number} A function returning floats in `[0, 1)`.
 */
function randomFrom(seed) {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Makes random bytes.
 *
 * @param {() => number} random The generator.
 * @param {number} length How many.
 * @returns {Uint8Array} The bytes.
 */
function randomBytes(random, length) {
  return Uint8Array.from({ length }, () => Math.floor(random() * 256));
}

/**
 * Makes texts from valid hex digits, most of them not valid: each of a set
 * of wrong characters in place of, and inserted before, a digit at the
 * start, the middle, and the end; a digit dropped or added; and the text in
 * uppercase and in mixed case (both valid).
 *
 * @param {string} text Valid text, non-empty.
 * @returns {Array<string>} The texts.
 */
function variantsOf(text) {
  const wrong = [
    'g', 'G', 'x', ' ', '\t', '\n', '_', '-', '+', '\x00', '\x80', 'é',
    '\ud800', '\u{1f600}', '０'
  ];
  const positions = new Set(
    [0, text.length >> 1, Math.max(0, text.length - 2), text.length - 1]);
  const result = [
    text.slice(0, -1), `${text}a`, text.toUpperCase(),
    [...text].map((c, i) => ((i & 1) ? c.toUpperCase() : c)).join('')
  ];

  for (const w of wrong) {
    for (const at of positions) {
      result.push(text.slice(0, at) + w + text.slice(at + 1));
      result.push(text.slice(0, at) + w + text.slice(at));
    }
  }

  return result;
}

/**
 * @type {Array<{ name: string, codec: typeof PortableByteCodec }>} The
 * implementations to test on their own: both, where both are available.
 */
const IMPLEMENTATIONS = [
  { name: 'portable', codec: PortableByteCodec },
  ...(HostByteCodec.isAvailable
    ? [{ name: 'host', codec: HostByteCodec }]
    : [])
];

describe('Hex', () => {
  test.each`
    bytes                 | text
    ${[]}                 | ${''}
    ${[0x00]}             | ${'00'}
    ${[0xab, 0xcd, 0xef]} | ${'abcdef'}
  `('converts $bytes and `$text` both ways', ({ bytes, text }) => {
    expect(Hex.encode(new Uint8Array(bytes))).toBe(text);
    expect([...Hex.decodeElseNull(text)]).toStrictEqual(bytes);
    expect([...Hex.decodeElseNull(text.toUpperCase())]).toStrictEqual(bytes);
  });

  test.each`
    text
    ${'0'}
    ${'0g'}
    ${'0x00'}
    ${'00 00'}
    ${'\u{1f600}'}
  `('returns `null` for `$text`', ({ text }) => {
    expect(Hex.decodeElseNull(text)).toBeNull();
  });

  test('encodes a range of the bytes, at every size', () => {
    const random = randomFrom(0x4e7);
    const bytes  = randomBytes(random, 300);

    for (let start = 0; start <= 20; start++) {
      for (const end of [start, start + 1, start + 7, start + 8, 299, 300]) {
        expect(Hex.encode(bytes, start, end))
          .toBe(referenceEncode(bytes.subarray(start, end)));
      }
    }
  });

  describe.each(IMPLEMENTATIONS)('the $name implementation', ({ codec }) => {
    test('converts random bytes of every length to 300 as the reference does', () => {
      const random = randomFrom(0x4e8);

      for (let length = 0; length <= 300; length++) {
        const bytes = randomBytes(random, length);
        const text  = codec.encodeHex(bytes);

        expect(text).toBe(referenceEncode(bytes));
        expect(codec.decodeHex(text)).toStrictEqual(bytes);
        expect(codec.decodeHex(text.toUpperCase())).toStrictEqual(bytes);
      }
    });

    test('returns `null` for exactly what the reference returns `null` for', () => {
      const random = randomFrom(0x4e9);

      for (const length of [1, 2, 3, 16, 39, 40, 41, 100]) {
        const text = referenceEncode(randomBytes(random, length));

        for (const variant of variantsOf(text)) {
          const expected = referenceDecode(variant);
          const got      = codec.decodeHex(variant);

          expect((got === null) ? null : [...got]).toStrictEqual(expected);
        }
      }
    });

    test('converts large random bytes both ways', () => {
      const random = randomFrom(0x4ea);

      for (const length of [4095, 4096, 65537]) {
        const bytes = randomBytes(random, length);
        const text  = codec.encodeHex(bytes);

        expect(text).toBe(referenceEncode(bytes));
        expect(codec.decodeHex(text)).toStrictEqual(bytes);
      }
    });
  });

  test('gives the same results through either implementation, and through the class at every size', () => {
    const random = randomFrom(0x4eb);

    for (let length = 1; length <= 200; length += 3) {
      const bytes = randomBytes(random, length);
      const text  = Hex.encode(bytes);

      expect(text).toBe(PortableByteCodec.encodeHex(bytes));

      for (const variant of [text, ...variantsOf(text)]) {
        const expected = PortableByteCodec.decodeHex(variant);

        expect(Hex.decodeElseNull(variant)).toStrictEqual(expected);
        if (HostByteCodec.isAvailable) {
          expect(HostByteCodec.decodeHex(variant)).toStrictEqual(expected);
          expect(HostByteCodec.encodeHex(bytes)).toBe(text);
        }
      }
    }
  });

  test('`checkEncodable()` is of how many bytes there are', () => {
    StringUtil._testing_withMaxLength(12, () => {
      Hex.checkEncodable(6);
      expect(() => Hex.checkEncodable(7)).toThrow(
        FlanRuntimeError.cannotWriteTooLong(12));
    });
  });

  describe('.encode()', () => {
    test('throws a runtime error for bytes whose text would be longer than a string can be', () => {
      StringUtil._testing_withMaxLength(12, () => {
        expect(Hex.encode(new Uint8Array(6))).toBe('000000000000');
        expect(() => Hex.encode(new Uint8Array(7))).toThrow(
          FlanRuntimeError.cannotWriteTooLong(12));
        expect(Hex.encode(new Uint8Array(20), 3, 9)).toBe('000000000000');
        expect(() => Hex.encode(new Uint8Array(20), 3, 10)).toThrow(
          FlanRuntimeError.cannotWriteTooLong(12));
      });
    });
  });
});
