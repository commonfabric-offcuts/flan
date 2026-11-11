/**
 * Benchmark cases for `TwosComplement`: converting a `bigint` to its bytes
 * and back, each over small negative values (8, 32, and 256 bytes, so that
 * the cost of a call and each change of method show) and, as a case of its
 * own, a large one (1 MiB, so that the cost per byte shows), reported in
 * nanoseconds per call. `scripts/dev-bench` runs them; see
 * `src/tester/bench/`.
 */

import { TwosComplement } from '@this/util';

/**
 * Makes a deterministic pseudo-random negative `bigint` (from xorshift32)
 * whose minimal bytes number exactly the given count.
 *
 * @param {number} length How many bytes.
 * @returns {bigint} The value.
 */
function valueOf(length) {
  const bytes = new Uint8Array(length);
  let   state = 0x9e3779b9;

  for (let i = 0; i < length; i++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    bytes[i] = state;
  }

  // A sign byte of `1`s, then a clear bit: minimal, and negative.
  bytes[0] = 0x80 | (bytes[0] & 0x3f);

  return TwosComplement.toBigint(bytes);
}

/**
 * Makes the named inputs of the given sizes, as values and as bytes.
 *
 * @param {ReadonlyArray<[string, number]>} sizes Each input's name and size.
 * @returns {ReadonlyArray<{ name: string,
 *   input: { value: bigint, bytes: Uint8Array } }>} The inputs.
 */
function inputsOf(sizes) {
  return Object.freeze(sizes.map(([name, length]) => {
    const value = valueOf(length);

    return Object.freeze({
      name,
      input: Object.freeze({ value, bytes: TwosComplement.fromBigint(value) })
    });
  }));
}

/** @type {ReadonlyArray<{ name: string, input: * }>} The small inputs. */
const SMALL = inputsOf([['8B', 8], ['32B', 32], ['256B', 256]]);

/** @type {ReadonlyArray<{ name: string, input: * }>} The large input. */
const LARGE = inputsOf([['1MiB', 1024 * 1024]]);

/**
 * @type {ReadonlyArray<{ name: string, kind: string, callsPerRun?: number,
 *   inputs: ReadonlyArray<{ name: string, input: * }>,
 *   run: (input: *, count: number) => number }>} The cases: each a name,
 *   the inputs, and the function that converts one of them the given number
 *   of times, returning a total derived from the results.
 */
export const CASES = Object.freeze([
  {
    name:   'twos-complement-from-bigint',
    kind:   'call',
    inputs: SMALL,
    run:    ({ value }, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        result += TwosComplement.fromBigint(value).length;
      }
      return result;
    }
  },
  {
    name:        'twos-complement-from-bigint-large',
    kind:        'call',
    callsPerRun: 1,
    inputs:      LARGE,
    run:         ({ value }, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        result += TwosComplement.fromBigint(value).length;
      }
      return result;
    }
  },
  {
    name:   'twos-complement-to-bigint',
    kind:   'call',
    inputs: SMALL,
    run:    ({ bytes }, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        result += (TwosComplement.toBigint(bytes) < 0n) ? 1 : 0;
      }
      return result;
    }
  },
  {
    name:        'twos-complement-to-bigint-large',
    kind:        'call',
    callsPerRun: 1,
    inputs:      LARGE,
    run:         ({ bytes }, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        result += (TwosComplement.toBigint(bytes) < 0n) ? 1 : 0;
      }
      return result;
    }
  }
].map((c) => Object.freeze(c)));
