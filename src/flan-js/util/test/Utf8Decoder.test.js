/* global TextEncoder */

import { FlanArgError, FlanSyntaxError } from '@this/error';
import { Utf8, Utf8Decoder } from '@this/util';

const bytes  = (...values) => new Uint8Array(values);
const encode = (text) => new TextEncoder().encode(text);

/**
 * Decodes bytes with the chunk boundaries at the given offsets, through a
 * fresh decoder, and returns the concatenated text.
 *
 * @param {Uint8Array} input The bytes.
 * @param {Array<number>} splits Offsets at which to start a new chunk.
 * @param {?string} [path] The path, for errors.
 * @returns {string} The text.
 */
function decodeSplit(input, splits, path = null) {
  const decoder = new Utf8Decoder(path);
  const edges   = [0, ...splits, input.length];
  let   text    = '';

  for (let i = 1; i < edges.length; i++) {
    text += decoder.decode(input.subarray(edges[i - 1], edges[i]));
  }

  return text + decoder.finish();
}

/**
 * Catches what decoding throws, in one piece or split.
 *
 * @param {Uint8Array} input The bytes.
 * @param {?Array<number>} splits The split offsets, or `null` for one piece.
 * @returns {*} The error.
 */
function errorOf(input, splits) {
  let caught = null;

  try {
    if (splits === null) {
      Utf8.decode(input, 'in.txt');
    } else {
      decodeSplit(input, splits, 'in.txt');
    }
  } catch (e) {
    caught = e;
  }

  if (caught === null) {
    throw new Error('Expected a throw.');
  }

  return caught;
}

// ASCII, a two-, a three-, and a four-byte sequence, and both kinds of line
// break, so that every sequence length and the line/column counting get
// split.
const SAMPLE_TEXT  = 'ab\r\ncé€\u{1f389}\nx\u{10ffff}y';
const SAMPLE_BYTES = encode(SAMPLE_TEXT);

describe('Utf8Decoder', () => {
  test('decodes the sample split at every offset, like the whole', () => {
    for (let split = 0; split <= SAMPLE_BYTES.length; split++) {
      expect(decodeSplit(SAMPLE_BYTES, [split])).toBe(SAMPLE_TEXT);
    }
  });

  test('decodes the sample one byte per chunk', () => {
    const splits = [...SAMPLE_BYTES.keys()].slice(1);

    expect(decodeSplit(SAMPLE_BYTES, splits)).toBe(SAMPLE_TEXT);
  });

  test('yields only completed sequences from each chunk', () => {
    const decoder = new Utf8Decoder();

    expect(decoder.decode(bytes(0x61, 0xc3))).toBe('a');
    expect(decoder.byteOffset).toBe(1);
    expect(decoder.decode(bytes(0xa9, 0xf0, 0x9f))).toBe('é');
    expect(decoder.byteOffset).toBe(3);
    expect(decoder.decode(bytes(0x8e))).toBe('');
    expect(decoder.decode(bytes(0x89, 0x0a))).toBe('\u{1f389}\n');
    expect(decoder.byteOffset).toBe(8);
    expect(decoder.finish()).toBe('');
  });

  test('tracks the location across chunks', () => {
    const decoder = new Utf8Decoder('f');

    decoder.decode(encode('a\nb'));
    decoder.decode(encode('c\u{1f389}'));

    expect(decoder.location).toStrictEqual({ path: 'f', line: 2, column: 4 });
  });

  test('counts `\\r` and `\\r\\n` as one line break each, split anywhere', () => {
    // `\r\n`, then `\r` alone (twice), then `\n` alone, so that the location
    // after it is line 5.
    const input = encode('a\r\nb\r\rc\nde');

    for (let split = 0; split <= input.length; split++) {
      const decoder = new Utf8Decoder('f');

      decoder.decode(input.subarray(0, split));
      decoder.decode(input.subarray(split));

      expect(decoder.location).toStrictEqual({ path: 'f', line: 5, column: 3 });
    }
  });

  test('locates an invalid sequence after `\\r` or `\\r\\n` as the whole does', () => {
    for (const [prefix, line, column] of [
      ['1\r', 2, 1], ['1\n\r', 3, 1], ['1\r\n', 2, 1], ['1\r\nb', 2, 2],
      ['1\r\r', 3, 1]
    ]) {
      const head    = encode(prefix);
      const input   = new Uint8Array([...head, 0xff]);
      const message = `in.txt:${line}:${column}: Invalid UTF-8 byte sequence at byte ${head.length}.`;

      expect(errorOf(input, null).message).toBe(message);

      for (let split = 0; split <= input.length; split++) {
        expect(errorOf(input, [split]).message).toBe(message);
      }
    }
  });

  test('locates an invalid sequence straddling a split as the whole does', () => {
    // `a`, newline, `b`, then a three-byte lead with a bad third byte.
    const input = bytes(0x61, 0x0a, 0x62, 0xe2, 0x82, 0x41, 0x63);
    const whole = errorOf(input, null);

    expect(whole).toBeInstanceOf(FlanSyntaxError);
    expect(whole.message)
      .toBe('in.txt:2:2: Invalid UTF-8 byte sequence at byte 3.');

    for (const split of [3, 4, 5, 6]) {
      expect(errorOf(input, [split]).message).toBe(whole.message);
    }
  });

  test('locates a truncated final sequence straddling a split as the whole does', () => {
    const input = bytes(0x61, 0x0a, 0x62, 0xf0, 0x9f, 0x8e);
    const whole = errorOf(input, null);

    expect(whole.message)
      .toBe('in.txt:2:2: Invalid UTF-8 byte sequence at byte 3.');

    for (const split of [3, 4, 5]) {
      expect(errorOf(input, [split]).message).toBe(whole.message);
    }
  });

  test('`finish()` throws a syntax error for a dangling partial sequence', () => {
    const decoder = new Utf8Decoder();

    expect(decoder.decode(bytes(0xc3))).toBe('');
    expect(() => decoder.finish())
      .toThrow('1:1: Invalid UTF-8 byte sequence at byte 0.');
  });

  test('throws an argument error for a non-array chunk', () => {
    // @ts-expect-error: a string for bytes, on purpose
    expect(() => new Utf8Decoder().decode('abc'))
      .toThrow(FlanArgError);
  });

  test('takes nothing more once finished', () => {
    const decoder = new Utf8Decoder();

    decoder.finish();

    expect(() => decoder.decode(bytes(0x61))).toThrow(FlanArgError);
    expect(() => decoder.finish()).toThrow(FlanArgError);
  });

  test('throws an argument error for a non-string path', () => {
    // @ts-expect-error: a number for a string, on purpose
    expect(() => new Utf8Decoder(5)).toThrow(FlanArgError);
  });
});

describe('Utf8Decoder with and without the host decoder', () => {
  /**
   * Decodes bytes chunk by chunk, recording what each step yields (text, or
   * the error message) and the decoder's offset and location after it.
   *
   * @param {Uint8Array} input The bytes.
   * @param {Array<number>} splits Offsets at which to start a new chunk.
   * @param {boolean} host Whether to let the decoder use the host's decoder.
   * @returns {Array<*>} The record.
   */
  const stepsOf = (input, splits, host) => {
    const decoder = new Utf8Decoder('f');
    const edges   = [0, ...splits, input.length];
    const steps   = [];

    if (!host) {
      decoder._testing_withoutHostDecoder();
    }

    try {
      for (let i = 1; i < edges.length; i++) {
        steps.push(decoder.decode(input.subarray(edges[i - 1], edges[i])),
          decoder.byteOffset, decoder.location);
      }
      steps.push(decoder.finish());
    } catch (e) {
      steps.push(/** @type {Error} */ (e).message);
    }

    return steps;
  };

  // Every byte of the sample replaced, in turn, by bytes that make or break
  // sequences: continuation bytes, leads of each length (with the
  // restricted second-byte ranges), bytes that are never valid, and each
  // character of a line break.
  const REPLACEMENTS = [
    0x0a, 0x0d, 0x41, 0x80, 0x9f, 0xa0, 0xbf, 0xc0, 0xc2, 0xdf, 0xe0, 0xed,
    0xef, 0xf0, 0xf4, 0xf5, 0xff
  ];

  const inputs = [SAMPLE_BYTES];

  for (let i = 0; i < SAMPLE_BYTES.length; i++) {
    for (const replacement of REPLACEMENTS) {
      const input = SAMPLE_BYTES.slice();
      input[i] = replacement;
      inputs.push(input);
    }
  }

  test('agree on every corruption of the sample, split anywhere', () => {
    for (const input of inputs) {
      for (let split = 0; split <= input.length; split++) {
        expect(stepsOf(input, [split], true))
          .toStrictEqual(stepsOf(input, [split], false));
      }

      const oneByOne = [...input.keys()].slice(1);
      expect(stepsOf(input, oneByOne, true))
        .toStrictEqual(stepsOf(input, oneByOne, false));
    }
  });
});
