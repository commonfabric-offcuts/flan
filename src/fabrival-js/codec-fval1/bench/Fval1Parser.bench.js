/**
 * Benchmark cases for `Fval1Parser`: reading text written in each FVAL1
 * form, with each `errors` read option, and reading bytes as `fvi` does (in
 * 64 KiB chunks, decoded as UTF-8 as they arrive); and reading the compact
 * text of the documents of many small values, by the memory the values
 * retain, per value. `scripts/dev-bench` times and measures them over its
 * documents; see `src/tester/bench/`.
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
 * Reads every value of a text, keeping them, and calling a function after
 * each.
 *
 * @param {string} text The text.
 * @param {boolean} stream Whether the text is a stream of values.
 * @param {() => void} sample The function.
 * @returns {Array<*>} The values.
 */
function keepAll(text, stream, sample) {
  if (!stream) {
    const value = Fval1Parser.parseOne(text);

    sample();
    return [value];
  }

  const values = [];

  for (const value of Fval1Parser.parseStream(text)) {
    values.push(value);
    sample();
  }

  return values;
}

/**
 * @type {ReadonlyArray<object>} The cases: each reading case a name, the
 *   writing function that makes the text to read, what to make of the text
 *   first (if anything), and the reading function; and the memory case,
 *   which reads the text of the documents it names and keeps the values, so
 *   that what they retain is measured.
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
  },
  {
    name:      'fval1-read-memory',
    kind:      'memory',
    documents: Object.freeze(['records', 'stream']),
    unit:      'value',
    retained:  true,
    write:     (v) => Fval1Stringifier.stringify(v, Fval1Stringifier.COMPACT),
    run:       ({ text, stream, count }, sample, keep) => {
      keep(keepAll(text, stream, sample));
      return count;
    }
  }
].map((c) => Object.freeze(c)));
