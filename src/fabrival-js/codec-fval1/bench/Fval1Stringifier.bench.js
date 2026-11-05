/**
 * Benchmark cases for `Fval1Stringifier`: each FVAL1 form, as plain text and as
 * spans. `scripts/dev-bench` times them over its documents; see
 * `src/tester/bench/`.
 */

import { Fval1Stringifier } from '@this/codec-fval1';

/**
 * @type {ReadonlyArray<{ name: string, styled: boolean,
 *   write: (value: *) => * }>} The cases: each a name, whether it is the
 *   styled path (spans) rather than the plain one (text), and the writing
 *   function.
 */
export const CASES = Object.freeze([
  {
    name:   'fval1-compact',
    styled: false,
    write:  (v) => Fval1Stringifier.stringify(v, Fval1Stringifier.COMPACT)
  },
  {
    name:   'fval1-indented',
    styled: false,
    write:  (v) =>
      Fval1Stringifier.stringify(v, Fval1Stringifier.SIMPLE_INDENTED)
  },
  {
    name:   'fval1-compact-spans',
    styled: true,
    write:  (v) => Fval1Stringifier.spans(v, Fval1Stringifier.COMPACT)
  },
  {
    name:   'fval1-indented-spans',
    styled: true,
    write:  (v) => Fval1Stringifier.spans(v, Fval1Stringifier.SIMPLE_INDENTED)
  }
].map((c) => Object.freeze(c)));
