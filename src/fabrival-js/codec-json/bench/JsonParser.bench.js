/**
 * Benchmark cases for `JsonParser`: reading compact JSON text with each
 * `errors` read option. `scripts/dev-bench` times them over its documents;
 * see `src/tester/bench/`.
 */

import { JsonParser, JsonStringifier } from '@this/codec-json';

/**
 * Reads every value of a text.
 *
 * @param {string} text The text.
 * @param {boolean} stream Whether the text is a stream of values.
 * @param {{ errors?: string }} options The read options.
 * @returns {number} How many values were read.
 */
function readAll(text, stream, options) {
  if (!stream) {
    JsonParser.parseOne(text, null, options);
    return 1;
  }

  let count = 0;

  for (const value_unused of JsonParser.parseStream(text, null, options)) {
    count++;
  }

  return count;
}

/**
 * @type {ReadonlyArray<{ name: string, kind: string,
 *   write: (value: *) => string,
 *   read: (input: *, stream: boolean) => number }>} The cases: each a name,
 *   the writing function that makes the text to read, and the reading
 *   function.
 */
export const CASES = Object.freeze([
  {
    name:  'json-read',
    kind:  'read',
    write: (v) => JsonStringifier.stringify(v, JsonStringifier.COMPACT),
    read:  (text, stream) => readAll(text, stream, {})
  },
  {
    name:  'json-read-minimal',
    kind:  'read',
    write: (v) => JsonStringifier.stringify(v, JsonStringifier.COMPACT),
    read:  (text, stream) => readAll(text, stream, { errors: 'minimal' })
  }
].map((c) => Object.freeze(c)));
