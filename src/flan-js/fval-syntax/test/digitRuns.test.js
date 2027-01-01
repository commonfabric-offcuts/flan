/**
 * Tests of the digits of a `blob` or `hash` value written in many runs,
 * read through `Fval1Parser` in every chunking: the hex and base64url
 * tokenizers here and the assembly of the payload from their runs.
 */

import { Fval1Parser } from '@this/codec-fval1';
import { Base64Url } from '@this/util';
import { chunkySource } from 'flan-tester/unit/chunkySource.js';

describe('the digits of a `blob` or `hash` value in many runs', () => {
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
   * Splits text into chunks of a given size.
   *
   * @param {string} text The text.
   * @param {number} size The size.
   * @returns {Iterator<string>} The chunks.
   */
  const chunksOf = (text, size) => {
    const chunks = [];

    for (let at = 0; at < text.length; at += size) {
      chunks.push(text.slice(at, at + size));
    }

    return chunks[Symbol.iterator]();
  };

  /**
   * Lays digits out in runs of random lengths, separated by a random choice
   * of whitespace and comments.
   *
   * @param {string} digits The digits.
   * @param {() => number} random The generator.
   * @param {number} most The longest run.
   * @returns {string} The text.
   */
  const raggedOf = (digits, random, most) => {
    const separators = [' ', '\n  ', '\r\n', '\t', ' /* c */ ', ' // c\n'];
    let   result     = '';

    for (let at = 0; at < digits.length;) {
      const length = 1 + Math.floor(random() * most);

      result += digits.slice(at, at + length)
        + separators[Math.floor(random() * separators.length)];
      at += length;
    }

    return result;
  };

  const random = randomFrom(58);
  const bytes  =
    Uint8Array.from({ length: 3000 }, () => Math.floor(random() * 256));
  const hex    = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  const b64    = Base64Url.encode(bytes);
  const mixed  = hex.replace(/[a-f]/g, (c, i) => ((i % 3) ? c : c.toUpperCase()));

  test.each`
  what                              | text
  ${'one run'}                      | ${`#0x[${hex}]`}
  ${'groups of 8, lines of 64'}     | ${`#0x [\n${hex.replace(/.{1,64}/g, (l) => `  ${l.replace(/(.{8})(?=.)/g, '$1 ')}\n`)}]`}
  ${'uppercase groups'}             | ${`#0x [${hex.toUpperCase().replace(/(.{8})/g, '$1 ')}]`}
  ${'mixed case, ragged runs'}      | ${`#0x [${raggedOf(mixed, random, 11)}]`}
  ${'single digits'}                | ${`#0x [${hex.split('').join(' ')}]`}
  ${'base64, one run'}              | ${`#base64[${b64}]`}
  ${'base64, lines of 48'}          | ${`#base64 [\n${b64.replace(/.{1,48}/g, '  $&\n')}]`}
  ${'base64, ragged runs'}          | ${`#base64 [${raggedOf(b64, random, 7)}]`}
  ${'a hash, one run'}              | ${`#base64[x:${b64}]`}
  ${'a hash, ragged runs'}          | ${`#base64 [x: ${raggedOf(b64, random, 5)}]`}
  ${'a hash, lines of 48'}          | ${`#base64 [x:\n${b64.replace(/.{1,48}/g, '  $&\n')}]`}
  ${'a hash in hex, ragged runs'}   | ${`#0x [ a.b@1 /* c */ : ${raggedOf(mixed, random, 11)}]`}
  `('reads the same bytes in every chunking: $what', ({ text }) => {
    for (const source of [text, chunkySource(text), chunksOf(text, 7),
      chunksOf(text, 100), chunksOf(text, 1000)]) {
      const value = /** @type {*} */ (Fval1Parser.parseOne(source));
      const read  = (value.typeName === 'hash') ? value.blob.value : value.value;

      expect([...read]).toStrictEqual([...bytes]);
    }
  });

  test.each`
  what                                       | text                                                | message
  ${'an odd count, mixed case, after many runs'} | ${`#0x [${raggedOf(mixed.slice(0, 501), random, 9)}]`} | ${`1:6: Odd number of hex digits: \`${mixed.slice(0, 501)}\`.`}
  ${'a bad digit after many runs'}           | ${`#0x [${'ab '.repeat(20)}0g]`}                 | ${'1:66: Invalid hex digits: `0g`.'}
  ${'a bad digit in a long run after many'}  | ${`#0x [${'ab '.repeat(20)}${'0'.repeat(300)}_]`} | ${`1:66: Invalid hex digits: \`${'0'.repeat(300)}_\`.`}
  ${'a comma after many runs'}               | ${`#0x [${'ab '.repeat(20)},]`}                  | ${'1:66: Unexpected token `,`; expected hex digits or `]`.'}
  ${'a colon after many runs'}               | ${`#0x [${'ab '.repeat(20)}:]`}                  | ${'1:66: Unexpected token `:`; expected hex digits or `]`.'}
  ${'a standard character after many runs'}  | ${`#base64 [${'AQID '.repeat(20)}A+ AQ]`}        | ${'1:10: Invalid base64 payload: `+` is a standard base64 character; base64url uses `-` and `_`.'}
  ${'padding after many runs'}               | ${`#base64 [${'AQID '.repeat(20)}AQ==]`}         | ${'1:10: Invalid base64 payload: Padding is not allowed.'}
  ${'a bad length after many runs'}          | ${`#base64 [${'AQID '.repeat(20)}A]`}            | ${'1:10: Invalid base64 payload: Invalid base64url length.'}
  ${'leftover bits after many runs'}         | ${`#base64 [x: ${'AQID '.repeat(20)}AB]`}        | ${'1:13: Invalid base64 payload: Non-canonical base64url: leftover bits are not zero.'}
  `('reports the same error in every chunking: $what', ({ text, message }) => {
    for (const source of [text, chunkySource(text), chunksOf(text, 7),
      chunksOf(text, 100)]) {
      expect(() => Fval1Parser.parseOne(source)).toThrow(message);
    }
  });
});
