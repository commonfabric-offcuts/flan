import { FlanArgError, FlanRuntimeError } from '@this/error';
import { Base64Url, StringUtil } from '@this/util';

import { HostByteCodec } from '#p/HostByteCodec';
import { PortableByteCodec } from '#p/PortableByteCodec';

/** @type {string} The base64url alphabet, by value. */
const ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/**
 * Encodes bytes as unpadded base64url the plain way, six bits at a time
 * from an accumulator, as the reference that the codecs are checked
 * against.
 *
 * @param {Uint8Array} bytes The bytes.
 * @returns {string} The text.
 */
function referenceEncode(bytes) {
  let result = '';
  let bits   = 0;
  let count  = 0;

  for (const b of bytes) {
    bits   = (bits << 8) | b;
    count += 8;

    while (count >= 6) {
      count  -= 6;
      result += ALPHABET[(bits >> count) & 0x3f];
      bits   &= (1 << count) - 1;
    }
  }

  return (count === 0)
    ? result
    : result + ALPHABET[(bits << (6 - count)) & 0x3f];
}

/**
 * Decodes canonical unpadded base64url the plain way, the reference
 * counterpart of {@link referenceEncode}.
 *
 * @param {string} text The text.
 * @returns {?Array<number>} The bytes, or `null` if `text` is not canonical
 *   unpadded base64url.
 */
function referenceDecode(text) {
  if ((text.length % 4) === 1) {
    return null;
  }

  const result = [];
  let   bits   = 0;
  let   count  = 0;

  for (const c of text) {
    const value = ALPHABET.indexOf(c);

    if ((value < 0) || (c.length !== 1)) {
      return null;
    }

    bits   = (bits << 6) | value;
    count += 6;

    if (count >= 8) {
      count -= 8;
      result.push((bits >> count) & 0xff);
      bits &= (1 << count) - 1;
    }
  }

  return (bits === 0) ? result : null;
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
 * Makes texts that are not canonical unpadded base64url, from a valid one:
 * each of a set of wrong characters in place of, and inserted before, a
 * digit at the start, the middle, and the end; a digit dropped or added;
 * padding; and every other final digit.
 *
 * @param {string} text Valid text, non-empty.
 * @returns {Array<string>} The texts, some of which are valid after all.
 */
function variantsOf(text) {
  const wrong = [
    '+', '/', '=', ' ', '\t', '\n', '\r', '\f', '.', '\x00', '\x7f', '\x80',
    '\xff', 'é', 'Ā', '\ud800', '\udc00', '\u{1f600}', 'ａ'
  ];
  const positions = new Set(
    [0, text.length >> 1, Math.max(0, text.length - 2), text.length - 1]);
  const result = [
    text.slice(0, -1), `${text}A`, `${text}=`, `${text}==`,
    ...[...ALPHABET].map((c) => text.slice(0, -1) + c)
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

describe('Base64Url', () => {
  test.each`
    bytes                 | text
    ${[]}                 | ${''}
    ${[0x00]}             | ${'AA'}
    ${[0xff]}             | ${'_w'}
    ${[0x01, 0x02]}       | ${'AQI'}
    ${[0x01, 0x02, 0x03]} | ${'AQID'}
    ${[0xfb, 0xff, 0xbf]} | ${'-_-_'}
  `('converts $bytes and `$text` both ways', ({ bytes, text }) => {
    expect(Base64Url.encode(new Uint8Array(bytes))).toBe(text);
    expect([...Base64Url.decode(text)]).toStrictEqual(bytes);
    expect(Base64Url.problemOf(text)).toBeNull();
  });

  test.each`
    text          | kind              | char
    ${'A'}        | ${'badLength'}    | ${null}
    ${'AAAAA'}    | ${'badLength'}    | ${null}
    ${'A+'}       | ${'badCharacter'} | ${'+'}
    ${'AA/A'}     | ${'badCharacter'} | ${'/'}
    ${'AA=='}     | ${'badCharacter'} | ${'='}
    ${'A A'}      | ${'badCharacter'} | ${' '}
    ${'A\u{1f600}A'} | ${'badCharacter'} | ${'\u{1f600}'}
    ${'AAA\u{1f600}'} | ${'badCharacter'} | ${'\u{1f600}'}
    ${'AAAA\u{1f600}'} | ${'badLength'} | ${null}
    ${'\u{1f600}'} | ${'badLength'}    | ${null}
    ${'A\ud800A'} | ${'badCharacter'} | ${'\ud800'}
    ${'AAA\ud800'} | ${'badCharacter'} | ${'\ud800'}
    ${'AB'}       | ${'nonCanonical'} | ${null}
    ${'AAB'}      | ${'nonCanonical'} | ${null}
  `('reports `$text` as $kind', ({ text, kind, char }) => {
    const problem = Base64Url.problemOf(text);

    expect(problem?.kind).toBe(kind);
    if (char !== null) {
      expect(problem?.char).toBe(char);
    }
    expect(Base64Url.decodeElseNull(text)).toBeNull();
    expect(() => Base64Url.decode(text)).toThrow(FlanArgError);
  });

  test('reports a bad length before a bad character, and a bad character before a non-canonical end', () => {
    expect(Base64Url.problemOf('+AAAA')?.kind).toBe('badLength');
    expect(Base64Url.problemOf('+B')?.kind).toBe('badCharacter');
    expect(Base64Url.problemOf('AB/B')?.char).toBe('/');
  });

  test('counts the length in code points, so that a character outside the BMP is one', () => {
    expect(Base64Url.problemOf('\u{1f600}AAA')?.char).toBe('\u{1f600}');
    expect(Base64Url.problemOf('\u{1f600}AAAA')?.kind).toBe('badLength');
  });

  describe('.lengthOf()', () => {
    test.each`
      text                        | length
      ${''}                       | ${0}
      ${'AQID'}                   | ${4}
      ${'A\u{1f600}'}             | ${2}
      ${'\u{1f600}\u{10ffff}'}    | ${2}
      ${'\ud800'}                 | ${1}
      ${'\ud800A'}                | ${2}
      ${'A\udc00'}                | ${2}
      ${'\udc00\ud800'}           | ${2}
      ${'\ud800\ud800\udc00'}     | ${2}
      ${'A\ud800\uffff\udc00'}    | ${3}
    `('counts `$text` as $length', ({ text, length }) => {
      expect(Base64Url.lengthOf(text)).toBe(length);
    });
  });

  describe.each(IMPLEMENTATIONS)('the $name implementation', ({ codec }) => {
    test('converts random bytes of every length to 300 as the reference does', () => {
      const random = randomFrom(0xba5e64);

      for (let length = 0; length <= 300; length++) {
        for (const bytes of [
          randomBytes(random, length),
          new Uint8Array(length),
          new Uint8Array(length).fill(0xff)
        ]) {
          const text = codec.encodeBase64url(bytes);

          expect(text).toBe(referenceEncode(bytes));
          expect([...codec.decodeBase64url(text)]).toStrictEqual([...bytes]);
        }
      }
    });

    test('returns `null` for exactly what the reference returns `null` for', () => {
      const random = randomFrom(0xbad64);

      for (const length of [1, 2, 3, 4, 5, 31, 32, 33, 96, 97, 98, 200]) {
        const text = referenceEncode(randomBytes(random, length));

        for (const variant of variantsOf(text)) {
          const expected = referenceDecode(variant);
          const got      = codec.decodeBase64url(variant);

          expect((got === null) ? null : [...got]).toStrictEqual(expected);
        }
      }
    });

    test('converts large random bytes both ways', () => {
      const random = randomFrom(0x1a29e);

      for (const length of [4095, 4096, 65537]) {
        const bytes = randomBytes(random, length);
        const text  = codec.encodeBase64url(bytes);

        expect(text).toBe(referenceEncode(bytes));
        expect(codec.decodeBase64url(text)).toStrictEqual(bytes);
      }
    });
  });

  test('gives the same results through either implementation, and through the class at every size', () => {
    const random = randomFrom(0x5eed);

    for (let length = 0; length <= 400; length += 7) {
      const bytes = randomBytes(random, length);
      const text  = Base64Url.encode(bytes);

      expect(text).toBe(PortableByteCodec.encodeBase64url(bytes));
      expect(Base64Url.decode(text)).toStrictEqual(bytes);

      for (const variant of variantsOf(text || 'AA')) {
        const expected = PortableByteCodec.decodeBase64url(variant);

        expect(Base64Url.decodeElseNull(variant)).toStrictEqual(expected);
        expect(Base64Url.problemOf(variant) === null).toBe(expected !== null);
        if (HostByteCodec.isAvailable) {
          expect(HostByteCodec.decodeBase64url(variant))
            .toStrictEqual(expected);
        }
      }
    }
  });

  describe('.decodeGroupsInto()', () => {
    test('decodes whole groups of every count to 200 into an array at an offset, as the reference decodes them', () => {
      const random = randomFrom(4);

      for (let groups = 0; groups <= 200; groups++) {
        const bytes  = randomBytes(random, groups * 3);
        const text   = referenceEncode(bytes);
        const offset = groups % 5;
        const target = new Uint8Array(offset + bytes.length + 2).fill(7);

        expect(Base64Url.decodeGroupsInto(text, target, offset))
          .toBe(bytes.length);
        expect([...target]).toStrictEqual(
          [...Array(offset).fill(7), ...bytes, 7, 7]);
      }
    });
  });

  test('`checkEncodable()` is of how many bytes there are', () => {
    StringUtil._testing_withMaxLength(12, () => {
      Base64Url.checkEncodable(9);
      expect(() => Base64Url.checkEncodable(10)).toThrow(
        FlanRuntimeError.cannotWriteTooLong(12));
    });
  });

  describe('.encode()', () => {
    test('throws a runtime error for bytes whose text would be longer than a string can be', () => {
      StringUtil._testing_withMaxLength(12, () => {
        expect(Base64Url.encode(new Uint8Array(9))).toBe('AAAAAAAAAAAA');
        expect(() => Base64Url.encode(new Uint8Array(10))).toThrow(
          FlanRuntimeError.cannotWriteTooLong(12));
      });
    });
  });
});
