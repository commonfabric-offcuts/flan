/* global TextEncoder */

import { FlanArgError } from '@this/error';
import { LineTally, Utf8, Utf8Decoder } from '@this/util';

const bytes  = (...values) => new Uint8Array(values);
const encode = (text) => new TextEncoder().encode(text);

/**
 * Decodes bytes with the chunk boundaries at the given offsets, through a
 * fresh decoder, as far as the decoding goes.
 *
 * @param {Uint8Array} input The bytes.
 * @param {Array<number>} splits Offsets at which to start a new chunk.
 * @returns {{ text: string, problemOffset: ?number }} The concatenated text,
 *   and where the decoding stopped, if it did.
 */
function decodeSplit(input, splits) {
  const decoder = new Utf8Decoder();
  const edges   = [0, ...splits, input.length];
  let   text    = '';

  for (let i = 1; i < edges.length; i++) {
    text += decoder.decode(input.subarray(edges[i - 1], edges[i]));

    if (decoder.problemOffset !== null) {
      return { text, problemOffset: decoder.problemOffset };
    }
  }

  text += decoder.finish();

  return { text, problemOffset: decoder.problemOffset };
}

/**
 * Gets the message of the error for an invalid sequence, as `Utf8.decode()`
 * gives it for the bytes whole, or, with splits, as a caller of the decoder
 * would make it from the text the decoder yields before the sequence.
 *
 * @param {Uint8Array} input The bytes.
 * @param {?Array<number>} splits The split offsets, or `null` for whole.
 * @returns {string} The message.
 */
function messageOf(input, splits) {
  if (splits === null) {
    try {
      Utf8.decode(input, 'in.txt');
    } catch (e) {
      return /** @type {Error} */ (e).message;
    }

    throw new Error('Expected a throw.');
  }

  const { text, problemOffset } = decodeSplit(input, splits);
  const tally                   = new LineTally();

  if (problemOffset === null) {
    throw new Error('Expected a problem.');
  }

  tally.add(text);

  return `in.txt:${tally.line}:${tally.column}: Invalid UTF-8 byte sequence at byte ${problemOffset}.`;
}

// ASCII, a two-, a three-, and a four-byte sequence, and both kinds of line
// break, so that every sequence length and the line/column counting get
// split.
const SAMPLE_TEXT  = 'ab\r\ncé€\u{1f389}\nx\u{10ffff}y';
const SAMPLE_BYTES = encode(SAMPLE_TEXT);

describe('Utf8Decoder', () => {
  test('decodes the sample split at every offset, like the whole', () => {
    for (let split = 0; split <= SAMPLE_BYTES.length; split++) {
      expect(decodeSplit(SAMPLE_BYTES, [split]))
        .toStrictEqual({ text: SAMPLE_TEXT, problemOffset: null });
    }
  });

  test('decodes the sample one byte per chunk', () => {
    const splits = [...SAMPLE_BYTES.keys()].slice(1);

    expect(decodeSplit(SAMPLE_BYTES, splits))
      .toStrictEqual({ text: SAMPLE_TEXT, problemOffset: null });
  });

  test('decodes bytes given whole to `finish()` in one call', () => {
    const decoder = new Utf8Decoder();

    expect(decoder.finish(SAMPLE_BYTES)).toBe(SAMPLE_TEXT);
    expect(decoder.byteOffset).toBe(SAMPLE_BYTES.length);
    expect(decoder.problemOffset).toBeNull();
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
    expect(decoder.problemOffset).toBeNull();
  });

  test('stops at an invalid sequence, after the text before it, and takes no more', () => {
    const decoder = new Utf8Decoder();

    expect(decoder.decode(encode('a\nb'))).toBe('a\nb');
    expect(decoder.decode(bytes(0x63, 0xff, 0x64))).toBe('c');
    expect(decoder.problemOffset).toBe(4);
    expect(decoder.byteOffset).toBe(4);
    expect(() => decoder.decode(bytes(0x61))).toThrow(FlanArgError);
    expect(() => decoder.finish()).toThrow(FlanArgError);
  });

  test('stops at the very first byte', () => {
    for (const splits of [[], [1]]) {
      expect(decodeSplit(bytes(0x80, 0x61), splits))
        .toStrictEqual({ text: '', problemOffset: 0 });
    }
  });

  test('`finish()` stops at a dangling partial sequence', () => {
    const decoder = new Utf8Decoder();

    expect(decoder.decode(bytes(0x61, 0xc3))).toBe('a');
    expect(decoder.problemOffset).toBeNull();
    expect(decoder.finish()).toBe('');
    expect(decoder.problemOffset).toBe(1);
  });

  test('locates an invalid sequence after `\\r` or `\\r\\n` as the whole does', () => {
    for (const [prefix, line, column] of [
      ['1\r', 2, 1], ['1\n\r', 3, 1], ['1\r\n', 2, 1], ['1\r\nb', 2, 2],
      ['1\r\r', 3, 1]
    ]) {
      const head    = encode(prefix);
      const input   = new Uint8Array([...head, 0xff]);
      const message = `in.txt:${line}:${column}: Invalid UTF-8 byte sequence at byte ${head.length}.`;

      expect(messageOf(input, null)).toBe(message);

      for (let split = 0; split <= input.length; split++) {
        expect(messageOf(input, [split])).toBe(message);
      }
    }
  });

  test('locates an invalid sequence straddling a split as the whole does', () => {
    // `a`, newline, `b`, then a three-byte lead with a bad third byte.
    const input = bytes(0x61, 0x0a, 0x62, 0xe2, 0x82, 0x41, 0x63);
    const whole = messageOf(input, null);

    expect(whole).toBe('in.txt:2:2: Invalid UTF-8 byte sequence at byte 3.');

    for (const split of [3, 4, 5, 6]) {
      expect(messageOf(input, [split])).toBe(whole);
    }
  });

  test('locates a truncated final sequence straddling a split as the whole does', () => {
    const input = bytes(0x61, 0x0a, 0x62, 0xf0, 0x9f, 0x8e);
    const whole = messageOf(input, null);

    expect(whole).toBe('in.txt:2:2: Invalid UTF-8 byte sequence at byte 3.');

    for (const split of [3, 4, 5]) {
      expect(messageOf(input, [split])).toBe(whole);
    }
  });

  test('throws an argument error for a non-array chunk', () => {
    // @ts-expect-error: a string for bytes, on purpose
    expect(() => new Utf8Decoder().decode('abc'))
      .toThrow(FlanArgError);
    // @ts-expect-error: a string for bytes, on purpose
    expect(() => new Utf8Decoder().finish('abc'))
      .toThrow(FlanArgError);
  });

  test('takes nothing more once finished', () => {
    const decoder = new Utf8Decoder();

    decoder.finish();

    expect(() => decoder.decode(bytes(0x61))).toThrow(FlanArgError);
    expect(() => decoder.finish()).toThrow(FlanArgError);
  });
});

describe('Utf8Decoder with and without the host decoder', () => {
  /**
   * Decodes bytes chunk by chunk, recording what each step yields and the
   * decoder's offsets after it, as far as the decoding goes.
   *
   * @param {Uint8Array} input The bytes.
   * @param {Array<number>} splits Offsets at which to start a new chunk.
   * @param {boolean} host Whether to let the decoder use the host's decoder.
   * @returns {Array<*>} The record.
   */
  const stepsOf = (input, splits, host) => {
    const decoder = new Utf8Decoder();
    const edges   = [0, ...splits, input.length];
    const steps   = [];

    if (!host) {
      decoder._testing_withoutHostDecoder();
    }

    for (let i = 1; i < edges.length; i++) {
      steps.push(decoder.decode(input.subarray(edges[i - 1], edges[i])),
        decoder.byteOffset, decoder.problemOffset);

      if (decoder.problemOffset !== null) {
        return steps;
      }
    }

    steps.push(decoder.finish(), decoder.byteOffset, decoder.problemOffset);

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
