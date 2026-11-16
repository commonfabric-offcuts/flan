/**
 * Benchmark cases for `Fvj1Parser`: reading FVJ1 text with each `errors`
 * read option, and reading bytes as `fvi` does (in 64 KiB chunks, decoded as
 * UTF-8 as they arrive), which `scripts/dev-bench` times over its documents;
 * and, by time per call, reading and writing back an array of the temporal
 * values (`fvj1-temporal`). See `src/tester/bench/`.
 */

import { Fvj1Parser, Fvj1Stringifier } from '@this/codec-fvj1';
import { Base64Url, TwosComplement, Utf8, Utf8Decoder } from '@this/util';

/** @type {number} How many bytes `fvi` reads at a time. */
const CHUNK_SIZE = 64 * 1024;

/**
 * Decodes bytes in chunks, as `fvi` reads a file.
 *
 * @param {Uint8Array} bytes The bytes.
 * @yields {string} Each chunk's text.
 */
function* chunksOf(bytes) {
  const decoder = new Utf8Decoder();

  for (let at = 0; at < bytes.length; at += CHUNK_SIZE) {
    const text = decoder.decode(bytes.subarray(at, at + CHUNK_SIZE));

    if (text !== '') {
      yield text;
    }
  }

  decoder.finish();
}

/**
 * Makes the FVJ1 text of an array of the four temporal values, a thousand of
 * them in turn, of up to twelve bytes of state each: the same text in every
 * build, whatever value it reads as there.
 *
 * @returns {string} The text.
 */
function makeTemporalText() {
  const tags  = ['EpochNsec@1', 'EpochDay@1', 'DurationNsec@1', 'DurationDay@1'];
  const items = [];

  for (let i = 0; i < 1000; i++) {
    const value = BigInt(i * 7919) ** BigInt(1 + (i % 4));
    const state = Base64Url.encode(
      TwosComplement.fromBigint((i % 2) ? -value : value));

    items.push(`{"/${tags[i % 4]}":"${state}"}`);
  }

  return `fvj1:[${items.join(',')}]`;
}

/** @type {?string} The text {@link makeTemporalText} makes, once made. */
let temporalText = null;

/**
 * @type {?import('@this/data-model').BaseFabricValue} The array
 * {@link temporalText} is the text of, once read.
 */
let temporal = null;

/**
 * Reads every value of a source.
 *
 * @param {string|Iterator<string>} source The text, or its chunks.
 * @param {boolean} stream Whether the text is a stream of values.
 * @param {{ errors?: string }} options The read options.
 * @returns {number} How many values were read.
 */
function readAll(source, stream, options) {
  if (!stream) {
    Fvj1Parser.parseOne(source, null, options);
    return 1;
  }

  let count = 0;

  for (const value_unused of Fvj1Parser.parseStream(source, null, options)) {
    count++;
  }

  return count;
}

/**
 * @type {ReadonlyArray<object>} The cases: each read case a name, the
 *   writing function that makes the text to read, what to make of the text
 *   first (if anything), and the reading function; and the call case, its
 *   inputs and the function that runs one.
 */
export const CASES = Object.freeze([
  {
    name:  'fvj1-read',
    kind:  'read',
    write: (v) => Fvj1Stringifier.stringify(v),
    read:  (text, stream) => readAll(text, stream, {})
  },
  {
    name:  'fvj1-read-minimal',
    kind:  'read',
    write: (v) => Fvj1Stringifier.stringify(v),
    read:  (text, stream) => readAll(text, stream, { errors: 'minimal' })
  },
  {
    name:    'fvj1-read-bytes',
    kind:    'read',
    write:   (v) => Fvj1Stringifier.stringify(v),
    prepare: (text) => Utf8.encode(text),
    read:    (bytes, stream) => readAll(chunksOf(bytes), stream, {})
  },
  {
    name:   'fvj1-temporal',
    kind:   'call',
    inputs: [
      { name: 'read', input: { write: false } },
      { name: 'write', input: { write: true } }
    ],
    run: ({ write }, count) => {
      const text   = (temporalText ??= makeTemporalText());
      const value  = (temporal ??= Fvj1Parser.parseOne(text));
      let   result = 0;

      for (let i = 0; i < count; i++) {
        result += write
          ? Fvj1Stringifier.stringify(value).length
          : Fvj1Parser.parseOne(text).length;
      }

      return result;
    }
  }
].map((c) => Object.freeze(c)));
