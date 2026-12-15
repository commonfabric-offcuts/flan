/**
 * Benchmark cases for `HashSha256`, the `sha256` hash algorithm
 * (`.hash(@sha256)`), which hashes `blob` values only: hashing small
 * values (32 bytes and 1 KiB, so that the cost of a call shows) and, as a
 * case of its own, a large one (1 MiB, so that the cost per byte shows),
 * reported in nanoseconds per call. Beside the raw SHA-256 cases (`sha256`)
 * they show what the value around the digest costs, and beside
 * `hash-fid1-blobs` what `fid1`'s byte stream costs. No value caches its
 * hash, so each call hashes the value afresh. `scripts/dev-bench` runs them;
 * see `src/tester/bench/`.
 */

import { FabricBlob } from '@this/data-model';
import { Flan } from '@this/flan';
import { HashSha256 } from '@this/hash-sha256';

// Hashing needs the algorithms registered, which `Flan.init()` does, as
// `fvi` does at startup. (Registering is synchronous; the promise is only for
// a fallback hasher, which nothing here uses.)
Flan.init();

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
 * Makes the named `blob` values of the given sizes.
 *
 * @param {ReadonlyArray<[string, number]>} sizes Each input's name and size.
 * @returns {ReadonlyArray<{ name: string, input: FabricBlob }>} The
 *   inputs.
 */
function inputsOf(sizes) {
  return Object.freeze(sizes.map(([name, length]) =>
    Object.freeze({ name, input: new FabricBlob(bytesOf(length)) })));
}

/** @type {ReadonlyArray<{ name: string, input: * }>} The small inputs. */
const SMALL = inputsOf([['32B', 32], ['1KiB', 1024]]);

/** @type {ReadonlyArray<{ name: string, input: * }>} The large input. */
const LARGE = inputsOf([['1MiB', 1024 * 1024]]);

/**
 * Hashes a value `count` times, as `.hash(@sha256)` does.
 *
 * @param {FabricBlob} value The value.
 * @param {number} count How many times.
 * @returns {number} The sum of the digests' first bytes, so that the hashing
 *   cannot be optimized away.
 */
function hashAll(value, count) {
  let result = 0;
  for (let i = 0; i < count; i++) {
    const hash = /** @type {import('@this/data-model').FabricHash} */
      (value.hash(HashSha256.NAME));
    result += hash.blob.value[0];
  }
  return result;
}

/**
 * @type {ReadonlyArray<{ name: string, kind: string, callsPerRun?: number,
 *   inputs: ReadonlyArray<{ name: string, input: * }>,
 *   run: (input: *, count: number) => number }>} The cases: each a name,
 *   the inputs, and the function that hashes one of them the given number
 *   of times.
 */
export const CASES = Object.freeze([
  {
    name:   'hash-sha256',
    kind:   'call',
    inputs: SMALL,
    run:    hashAll
  },
  {
    name:        'hash-sha256-large',
    kind:        'call',
    callsPerRun: 1,
    inputs:      LARGE,
    run:         hashAll
  }
].map((c) => Object.freeze(c)));
