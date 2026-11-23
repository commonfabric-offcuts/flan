/**
 * Tests of reading long tokens split across chunks, through the three
 * readers built on the tokenizers here (`Fval1Parser`, `JsonParser`, and
 * `Fvj1Parser`): every split of a text reads as the whole text does.
 */

import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { Fvj1Parser } from '@this/codec-fvj1';
import { JsonParser } from '@this/codec-json';
import { FabricString } from '@this/data-model';
import { FabrivalSyntaxError } from '@this/error';

/**
 * Delivers a text in chunks whose sizes come from a seeded generator, from 1
 * to `maxSize`.
 *
 * @param {string} text The text.
 * @param {() => number} random The generator, giving numbers in `[0, 1)`.
 * @param {number} maxSize The largest chunk size.
 * @yields {string} The chunks.
 */
function* randomChunksOf(text, random, maxSize) {
  for (let at = 0; at < text.length; /* empty */) {
    const size = 1 + Math.floor(random() * maxSize);

    yield text.slice(at, at + size);
    at += size;
  }
}

/**
 * Makes a seeded generator of numbers in `[0, 1)`, so that every run is the
 * same.
 *
 * @param {number} seed The seed.
 * @returns {() => number} The generator.
 */
const seededRandom = (seed) => {
  let state = seed;

  return () => {
    state = ((state * 1103515245) + 12345) % 2147483648;
    return state / 2147483648;
  };
};

/**
 * Reads a text with a parser, returning the value written back compactly
 * as FVAL1, or the error message.
 *
 * @param {(source: *, path: ?string, options: object) => *} parseOne The
 *   parser's `parseOne()`.
 * @param {string|Iterator<string>} source The text, or its chunks.
 * @param {object} options The read options.
 * @returns {string} The outcome.
 */
const outcomeOf = (parseOne, source, options) => {
  try {
    const value = parseOne(source, null, options);
    return `value: ${Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT)}`;
  } catch (e) {
    if (!(e instanceof FabrivalSyntaxError)) {
      throw e;
    }

    return `error: ${e.message}`;
  }
};

describe('long tokens across chunk boundaries', () => {
  // Pieces of each kind of token, so that a chunk boundary falls before,
  // after, and inside each: escapes, surrogate pairs (raw and escaped, and
  // lone surrogates), and raw line breaks.
  const FVAL1_STRING_PIECES = [
    'a', 'xyz', 'é', '\u{1f600}', '\\n', '\\\\', '\\"', '\\e', '\\u{1f600}',
    '\\u{41}', '\\u{d800}', '\\u{dc00}', '\r\n', '\r', '\n', '\t', '\\\r\n',
    '\\\n'
  ];
  const JSON_STRING_PIECES = [
    'a', 'xyz', 'é', '\u{1f600}', '\\n', '\\\\', '\\"', '\\/', '\\u00e9',
    '\\ud83d\\ude00', '\\ud83d', '\\ude00'
  ];
  const HEX_PIECES    = ['ab', '0F', '9', 'c', ' ', '\n', '  ', '/* c */'];
  const BASE64_PIECES = ['AQID', 'BAUG', '-_-_', 'zz', ' ', '\n'];

  /**
   * Makes a text from random pieces.
   *
   * @param {() => number} random The generator.
   * @param {ReadonlyArray<string>} pieces The pieces.
   * @param {number} count How many.
   * @returns {string} The text.
   */
  const piecesOf = (random, pieces, count) =>
    Array.from({ length: count },
      () => pieces[Math.floor(random() * pieces.length)]).join('');

  /**
   * Makes the texts to read: well-formed tokens of every long kind, and
   * malformed ones (cut short, or with a bad character inside).
   *
   * @param {number} seed The seed.
   * @param {string} format `fval1`, `json`, or `fvj1`.
   * @returns {Array<string>} The texts.
   */
  const textsOf = (seed, format) => {
    const random = seededRandom(seed);
    const digits = (alphabet, count) => piecesOf(random, [...alphabet], count);
    const result = [];

    for (let i = 0; i < 6; i++) {
      const count = 5 + Math.floor(random() * 30);

      switch (format) {
        case 'fval1': {
          result.push(
            `"${piecesOf(random, FVAL1_STRING_PIECES, count)}"`,
            `#0x [${piecesOf(random, HEX_PIECES, count)}]`,
            `#base64 [${piecesOf(random, BASE64_PIECES, count)}]`,
            `-${digits('123456789', 1)}${digits('0123456789_', count)}1`,
            `0x${digits('0123456789abcdefABCDEF_', count)}f`);
          break;
        }

        case 'json': {
          result.push(
            `"${piecesOf(random, JSON_STRING_PIECES, count)}"`,
            `-${digits('123456789', 1)}${digits('0123456789', count % 20)}.5e-3`);
          break;
        }

        case 'fvj1': {
          result.push(
            `fvj1:"${piecesOf(random, JSON_STRING_PIECES, count)}"`,
            `fvj1:{"/Bytes@1":"${piecesOf(random, ['AQID', 'BAUG', '-_-_'], count)}"}`,
            `fvj1:{"/BigInt@1":"${piecesOf(random, ['AQID', 'f39_'], count)}"}`);
          break;
        }
      }
    }

    // Malformed: each text cut short, and with a bad character or escape
    // put inside it.
    for (const text of [...result]) {
      const at = 1 + Math.floor(random() * (text.length - 2));
      const bad = ['\\q', '\x01', 'g', '+', '\\u{110000}', '"'][Math.floor(random() * 6)];

      result.push(text.slice(0, at), `${text.slice(0, at)}${bad}${text.slice(at)}`);
    }

    return result;
  };

  const READERS = [
    {
      format:   'fval1',
      parseOne: (source, path, options) =>
        Fval1Parser.parseOne(source, path, options)
    },
    {
      format:   'json',
      parseOne: (source, path, options) =>
        JsonParser.parseOne(source, path, options)
    },
    {
      format:   'fvj1',
      parseOne: (source, path, options) =>
        Fvj1Parser.parseOne(source, path, options)
    }
  ];

  describe.each(READERS)('$format', ({ format, parseOne }) => {
    test('reads the same split at every position as in one chunk', () => {
      for (const text of textsOf(1, format)) {
        for (const options of [{}, { errors: 'minimal' }]) {
          const whole = outcomeOf(parseOne, text, options);

          for (let at = 1; at < text.length; at++) {
            const halves  = [text.slice(0, at), text.slice(at)];
            const outcome =
              outcomeOf(parseOne, halves[Symbol.iterator](), options);

            expect({ text, at, outcome })
              .toStrictEqual({ text, at, outcome: whole });
          }
        }
      }
    });

    test('reads the same in random small chunks as in one', () => {
      const random = seededRandom(2);

      for (let seed = 10; seed < 40; seed++) {
        for (const text of textsOf(seed, format)) {
          const whole = outcomeOf(parseOne, text, {});

          for (const maxSize of [1, 3, 7]) {
            const chunks = randomChunksOf(text, random, maxSize);

            expect({ text, outcome: outcomeOf(parseOne, chunks, {}) })
              .toStrictEqual({ text, outcome: whole });
          }
        }
      }
    });
  });

  test('reads a token of many 64 KiB chunks, and reports one cut short where it ends', () => {
    const piece  = 'ab\\n\u{1f600}\r\n';
    const body   = piece.repeat(70000);
    const text   = `"""\n${body}"""`;
    const chunks = (t) => randomChunksOf(t, seededRandom(3), 65536);

    const fval1 = Fval1Parser.parseOne(chunks(text));
    const json  =
      JsonParser.parseOne(chunks(`"${'ab\\n\u{1f600}'.repeat(70000)}"`));

    expect(fval1.equals(new FabricString('ab\n\u{1f600}\n'.repeat(70000))))
      .toBe(true);
    expect(json.equals(new FabricString('ab\n\u{1f600}'.repeat(70000))))
      .toBe(true);
    expect(() => Fval1Parser.parseOne(chunks(`"""\n${body}`)))
      .toThrow('70002:1: Unterminated string.');
  });
});
