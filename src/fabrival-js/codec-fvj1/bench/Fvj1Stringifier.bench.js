/**
 * Benchmark cases for `Fvj1Stringifier`, as plain text and as spans.
 * `scripts/dev-bench` times them over its documents; see
 * `src/tester/bench/`.
 */

import { Fvj1Stringifier } from '@this/codec-fvj1';

/**
 * @type {ReadonlyArray<{ name: string, styled: boolean,
 *   write: (value: *) => * }>} The cases: each a name, whether it is the
 *   styled path (spans) rather than the plain one (text), and the writing
 *   function.
 */
export const CASES = Object.freeze([
  {
    name:   'fvj1',
    styled: false,
    write:  (v) => Fvj1Stringifier.stringify(v)
  },
  {
    name:   'fvj1-spans',
    styled: true,
    write:  (v) => Fvj1Stringifier.spans(v)
  }
].map((c) => Object.freeze(c)));
