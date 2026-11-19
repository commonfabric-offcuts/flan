/**
 * Benchmark cases for `Hex`: decoding and encoding, each over small values
 * (4 bytes, as one group of the FVAL1 `blob` form, and 32 and 256 bytes,
 * so that the cost of a call shows) and, as a case of its own, a large one
 * (1 MiB, so that the cost per byte shows), reported in nanoseconds per
 * call. `scripts/dev-bench` runs them; see `src/tester/bench/`.
 */

import { Hex } from '@this/util';

/**
 * Makes deterministic pseudo-random bytes (xorshift32).
 *
 * @param {number} length How many.
 * @returns {Uint8Array} The bytes.
 */
function bytesOf(length) {
  const result = new Uint8Array(length);
  let   state  = 0x9e3779b9;

  for (let i = 0; i < length; i++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    result[i] = state;
  }

  return result;
}

/**
 * Makes the named inputs of the given sizes, as bytes and as hex.
 *
 * @param {ReadonlyArray<[string, number]>} sizes Each input's name and size.
 * @returns {ReadonlyArray<{ name: string,
 *   input: { bytes: Uint8Array, text: string } }>} The inputs.
 */
function inputsOf(sizes) {
  return Object.freeze(sizes.map(([name, length]) => {
    const bytes = bytesOf(length);

    return Object.freeze({
      name,
      input: Object.freeze({ bytes, text: Hex.encode(bytes) })
    });
  }));
}

/** @type {ReadonlyArray<{ name: string, input: * }>} The small inputs. */
const SMALL = inputsOf([['4B', 4], ['32B', 32], ['256B', 256]]);

/** @type {ReadonlyArray<{ name: string, input: * }>} The large input. */
const LARGE = inputsOf([['1MiB', 1024 * 1024]]);

/**
 * @type {ReadonlyArray<{ name: string, kind: string, callsPerRun?: number,
 *   inputs: ReadonlyArray<{ name: string, input: * }>,
 *   run: (input: *, count: number) => number }>} The cases: each a name,
 *   the inputs, and the function that calls the code under test on one of
 *   them the given number of times, returning the total length of the
 *   results.
 */
export const CASES = Object.freeze([
  {
    name:   'hex-decode',
    kind:   'call',
    inputs: SMALL,
    run:    ({ text }, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        result += Hex.decodeElseNull(text)?.length ?? 0;
      }
      return result;
    }
  },
  {
    name:        'hex-decode-large',
    kind:        'call',
    callsPerRun: 1,
    inputs:      LARGE,
    run:         ({ text }, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        result += Hex.decodeElseNull(text)?.length ?? 0;
      }
      return result;
    }
  },
  {
    name:   'hex-encode',
    kind:   'call',
    inputs: SMALL,
    run:    ({ bytes }, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        result += Hex.encode(bytes).length;
      }
      return result;
    }
  },
  {
    name:        'hex-encode-large',
    kind:        'call',
    callsPerRun: 1,
    inputs:      LARGE,
    run:         ({ bytes }, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        result += Hex.encode(bytes).length;
      }
      return result;
    }
  }
].map((c) => Object.freeze(c)));
