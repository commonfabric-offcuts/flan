/**
 * Benchmark cases for `DebugStringifier`: each `debug` form, as plain text
 * and as spans. `scripts/dev-bench` times them over its documents; see
 * `src/tester/bench/`. Over those documents the text is FVAL1's, so these
 * measure what sharing FVAL1's layout costs the `debug` form.
 */

import { DebugStringifier } from '@this/codec-debug';

/**
 * @type {ReadonlyArray<{ name: string, styled: boolean,
 *   write: (value: *) => * }>} The cases: each a name, whether it is the
 *   styled path (spans) rather than the plain one (text), and the writing
 *   function.
 */
export const CASES = Object.freeze([
  {
    name:   'debug-compact',
    styled: false,
    write:  (v) => DebugStringifier.stringify(v, DebugStringifier.COMPACT)
  },
  {
    name:   'debug-indented',
    styled: false,
    write:  (v) =>
      DebugStringifier.stringify(v, DebugStringifier.SIMPLE_INDENTED)
  },
  {
    name:   'debug-compact-spans',
    styled: true,
    write:  (v) => DebugStringifier.spans(v, DebugStringifier.COMPACT)
  },
  {
    name:   'debug-indented-spans',
    styled: true,
    write:  (v) => DebugStringifier.spans(v, DebugStringifier.SIMPLE_INDENTED)
  }
].map((c) => Object.freeze(c)));
