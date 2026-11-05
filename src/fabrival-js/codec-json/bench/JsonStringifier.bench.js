/**
 * Benchmark cases for `JsonStringifier`: each form, as plain text, and the
 * indented form as spans. `scripts/dev-bench` times them over its documents;
 * see `src/tester/bench/`.
 */

import { JsonStringifier } from '@this/codec-json';

/**
 * @type {ReadonlyArray<{ name: string, styled: boolean,
 *   write: (value: *) => * }>} The cases: each a name, whether it is the
 *   styled path (spans) rather than the plain one (text), and the writing
 *   function.
 */
export const CASES = Object.freeze([
  {
    name:   'json-compact',
    styled: false,
    write:  (v) => JsonStringifier.stringify(v, JsonStringifier.COMPACT)
  },
  {
    name:   'json-indented',
    styled: false,
    write:  (v) =>
      JsonStringifier.stringify(v, JsonStringifier.SIMPLE_INDENTED)
  },
  {
    name:   'json-indented-spans',
    styled: true,
    write:  (v) => JsonStringifier.spans(v, JsonStringifier.SIMPLE_INDENTED)
  }
].map((c) => Object.freeze(c)));
