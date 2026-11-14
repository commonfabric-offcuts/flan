/**
 * Benchmark cases for `Fval1Parser`: reading text written in each FVAL1
 * form, with each `errors` read option, and reading bytes as `fvi` does (in
 * 64 KiB chunks, decoded as UTF-8 as they arrive); reading the compact
 * text of the documents of many small values, by the memory the values
 * retain, per value; and reading arrays of many elements of one kind each,
 * by the memory each element retains, so that what a value of each type
 * costs shows. `scripts/dev-bench` times and measures them over its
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
 * Makes the FVAL1 text of an array of elements, as one flat string, so that
 * reading it does not make it flat, which would count against what the read
 * retains.
 *
 * @param {number} count How many elements.
 * @param {(i: number) => string} elementText Function that makes the text
 *   of the element at an index.
 * @returns {string} The text.
 */
function arrayText(count, elementText) {
  const pieces = ['['];

  for (let i = 0; i < count; i++) {
    pieces.push((i === 0) ? '' : ',', elementText(i));
  }

  pieces.push(']');

  return pieces.join('');
}

/**
 * Makes the text of an index, padded with zeros to a given length.
 *
 * @param {number} i The index.
 * @param {number} length The length.
 * @returns {string} The text.
 */
function padded(i, length) {
  return String(i).padStart(length, '0');
}

/**
 * Makes an input of the case that measures what an element of each kind
 * retains: an array of many elements of one kind, with the count of
 * elements and a function that makes its text.
 *
 * @param {string} name The input's name.
 * @param {number} count How many elements.
 * @param {(i: number) => string} elementText Function that makes the text
 *   of the element at an index.
 * @returns {{ name: string, input: { count: number, text: () => string } }}
 *   The input.
 */
function elementInput(name, count, elementText) {
  return Object.freeze({
    name,
    input: Object.freeze({
      count,
      text: () => arrayText(count, elementText)
    })
  });
}

/**
 * @type {ReadonlyArray<{ name: string, input: { count: number,
 *   text: () => string } }>} The inputs of the case that measures what an
 *   element of each kind retains. The integers are small and the strings and
 *   symbols ASCII, each element different from the others.
 */
const ELEMENT_INPUTS = Object.freeze([
  elementInput('int', 100_000, (i) => String(i)),
  elementInput('float', 100_000, (i) => `${i}.5`),
  elementInput('string-8', 100_000, (i) => `"${padded(i, 8)}"`),
  elementInput('string-64', 100_000, (i) => `"${padded(i, 64)}"`),
  elementInput('symbol-8', 100_000, (i) => `@s${padded(i, 7)}`),
  elementInput('array-0', 100_000, () => '[]'),
  elementInput('array-3', 100_000, (i) => `[${i},${i + 1},${i + 2}]`),
  elementInput('record-0', 100_000, () => '{}'),
  elementInput('record-1', 100_000, (i) => `{a:${i}}`),
  elementInput('record-3', 50_000, (i) => `{a:${i},b:${i + 1},c:${i + 2}}`),
  elementInput('record-10', 20_000,
    (i) => `{${[...'abcdefghij'].map((k, j) => `${k}:${i + j}`).join(',')}}`),
  elementInput('record-100', 2_000,
    (i) => `{${Array.from({ length: 100 },
      (_unused, j) => `k${padded(j, 3)}:${i + j}`).join(',')}}`)
]);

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
  },
  {
    name:     'fval1-element-memory',
    kind:     'memory',
    inputs:   ELEMENT_INPUTS,
    unit:     'element',
    retained: true,
    prepare:  ({ count, text }) => ({ count, text: text() }),
    run:      ({ count, text }, sample, keep) => {
      keep(keepAll(text, false, sample));
      return count;
    }
  }
].map((c) => Object.freeze(c)));
