/**
 * Benchmark cases for `Fval1Parser`: reading text written in each FVAL1
 * form, with each `errors` read option, and reading bytes as `fvi` does (in
 * 64 KiB chunks, decoded as UTF-8 as they arrive). `scripts/dev-bench` times
 * them over its documents; see `src/tester/bench/`.
 */

import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { Utf8, Utf8Decoder } from '@this/util';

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
 * Reads every value of a source.
 *
 * @param {string|Iterator<string>} source The text, or its chunks.
 * @param {boolean} stream Whether the text is a stream of values.
 * @param {{ errors?: string }} options The read options.
 * @returns {number} How many values were read.
 */
function readAll(source, stream, options) {
  if (!stream) {
    Fval1Parser.parseOne(source, null, options);
    return 1;
  }

  let count = 0;

  for (const value_unused of Fval1Parser.parseStream(source, null, options)) {
    count++;
  }

  return count;
}

/**
 * @type {ReadonlyArray<{ name: string, kind: string,
 *   write: (value: *) => string, prepare?: (text: string) => *,
 *   read: (input: *, stream: boolean) => number }>} The cases: each a name,
 *   the writing function that makes the text to read, what to make of the
 *   text first (if anything), and the reading function.
 */
export const CASES = Object.freeze([
  {
    name:  'fval1-read',
    kind:  'read',
    write: (v) => Fval1Stringifier.stringify(v, Fval1Stringifier.COMPACT),
    read:  (text, stream) => readAll(text, stream, {})
  },
  {
    name:  'fval1-read-minimal',
    kind:  'read',
    write: (v) => Fval1Stringifier.stringify(v, Fval1Stringifier.COMPACT),
    read:  (text, stream) => readAll(text, stream, { errors: 'minimal' })
  },
  {
    name:  'fval1-read-indented',
    kind:  'read',
    write: (v) =>
      Fval1Stringifier.stringify(v, Fval1Stringifier.SIMPLE_INDENTED),
    read:  (text, stream) => readAll(text, stream, {})
  },
  {
    name:    'fval1-read-bytes',
    kind:    'read',
    write:   (v) => Fval1Stringifier.stringify(v, Fval1Stringifier.COMPACT),
    prepare: (text) => Utf8.encode(text),
    read:    (bytes, stream) => readAll(chunksOf(bytes), stream, {})
  }
].map((c) => Object.freeze(c)));
