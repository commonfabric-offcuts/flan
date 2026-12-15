/**
 * Benchmark cases for `FlanHash`, the `flan` hash algorithm (`.hash(@flan)`):
 * hashing each generated document's value, read back from its compact FVAL1
 * text, and reported in megabytes of that text per second, as `hash-fid1`
 * reports the `fid1` algorithm, so that the two sit side by side; a stream
 * document's values are hashed one by one. Then, by time per call, hashing a
 * large `blob` value (16 MiB), where the cost is per byte of the payload.
 * The documents hold data only: `flan`'s stream for data is `fid1`'s after
 * its prefix. No value caches its hash, so each call hashes the value
 * afresh. `scripts/dev-bench` runs them; see `src/tester/bench/`.
 */

import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { FabricBlob } from '@this/data-model';
import { Flan } from '@this/flan';
import { FlanHash } from '@this/hash-flan';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

// Hashing needs the algorithms registered, which `Flan.init()` does, as
// `fvi` does at startup. (Registering is synchronous; the promise is only for
// a fallback hasher, which nothing here uses.)
Flan.init();

/**
 * Hashes a value as `.hash(@flan)` does.
 *
 * @param {BaseFabricValue} value The value.
 * @returns {number} The first byte of the digest, so that the hashing cannot
 *   be optimized away.
 */
function hashOf(value) {
  const hash = /** @type {import('@this/data-model').FabricHash} */
    (value.hash(FlanHash.NAME));

  return hash.blob.value[0];
}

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
 * @type {ReadonlyArray<{ name: string, input: { value: ?FabricBlob } }>} The
 *   large input, whose value is made on first use.
 */
const BLOBS = Object.freeze([
  Object.freeze({ name: '16MiB', input: { value: null } })
]);

/**
 * @type {ReadonlyArray<object>} The cases.
 */
export const CASES = Object.freeze([
  Object.freeze({
    name:    'hash-flan',
    kind:    'read',
    write:   (/** @type {BaseFabricValue} */ v) =>
      Fval1Stringifier.stringify(v, Fval1Stringifier.COMPACT),
    prepare: (/** @type {string} */ text) => [...Fval1Parser.parseStream(text)],
    read:    (/** @type {Array<BaseFabricValue>} */ values) => {
      let result = 0;
      for (const value of values) {
        result += hashOf(value);
      }
      return result;
    }
  }),
  Object.freeze({
    name:        'hash-flan-blobs',
    kind:        'call',
    callsPerRun: 1,
    inputs:      BLOBS,
    run:         (/** @type {{ value: ?FabricBlob }} */ input,
        /** @type {number} */ count) => {
      input.value ??= new FabricBlob(bytesOf(16 * 1024 * 1024));

      let result = 0;
      for (let i = 0; i < count; i++) {
        result += hashOf(input.value);
      }
      return result;
    }
  })
]);
