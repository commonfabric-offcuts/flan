/**
 * Benchmark cases for each SHA-256 implementation `Sha256` selects among
 * (`node`, over `node:crypto`, and `noble`, over `@noble/hashes`), each
 * timed on its own, whichever one is selected: digesting bytes in one
 * update, over small inputs (32 bytes and 1 KiB, so that the cost of a call
 * shows) and, as a case of its own, a large one (1 MiB, so that the cost
 * per byte shows); digesting them in 8-byte updates, as a hasher fed piece
 * by piece would be (the small inputs, and the large one as a case of its
 * own); and digesting the large one in 64 KiB updates. All are reported in
 * nanoseconds per call, a call being a whole digest. An implementation that
 * is not available here has its cases skipped, with the reason.
 * `scripts/dev-bench` runs them; see `src/tester/bench/`.
 */

import { NobleHasher } from '#p/NobleHasher';
import { NodeHasher } from '#p/NodeHasher';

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
 * Splits bytes into pieces of a given size (the last possibly shorter), as
 * views of them.
 *
 * @param {Uint8Array} bytes The bytes.
 * @param {number} size The size of a piece.
 * @returns {ReadonlyArray<Uint8Array>} The pieces.
 */
function piecesOf(bytes, size) {
  const result = [];

  for (let at = 0; at < bytes.length; at += size) {
    result.push(bytes.subarray(at, at + size));
  }

  return Object.freeze(result);
}

/**
 * Makes the named inputs of the given sizes, each as the pieces to feed in
 * as updates.
 *
 * @param {ReadonlyArray<[string, number]>} sizes Each input's name and size.
 * @param {?number} pieceSize The size of a piece, or `null` for one piece
 *   of the whole.
 * @returns {ReadonlyArray<{ name: string,
 *   input: ReadonlyArray<Uint8Array> }>} The inputs.
 */
function inputsOf(sizes, pieceSize) {
  return Object.freeze(sizes.map(([name, length]) => Object.freeze({
    name,
    input: piecesOf(bytesOf(length), pieceSize ?? length)
  })));
}

/** @type {ReadonlyArray<[string, number]>} The small sizes. */
const SMALL_SIZES = Object.freeze([['32B', 32], ['1KiB', 1024]]);

/** @type {ReadonlyArray<[string, number]>} The large size. */
const LARGE_SIZES = Object.freeze([['1MiB', 1024 * 1024]]);

/**
 * Makes an operation that each implementation is timed doing.
 *
 * @param {string} operation The operation's name, as it appears in the
 *   cases' names.
 * @param {?number} callsPerRun How many calls a timed run makes, or `null`
 *   for the runner's default.
 * @param {ReadonlyArray<[string, number]>} sizes Each input's name and size.
 * @param {?number} pieceSize The size of an update, or `null` for one
 *   update of the whole.
 * @returns {{ operation: string, callsPerRun: ?number,
 *   inputs: ReadonlyArray<{ name: string,
 *   input: ReadonlyArray<Uint8Array> }> }} The operation, with its inputs
 *   as the pieces to update with.
 */
function operationOf(operation, callsPerRun, sizes, pieceSize) {
  return Object.freeze({
    operation,
    callsPerRun,
    inputs: inputsOf(sizes, pieceSize)
  });
}

/**
 * @type {ReadonlyArray<{ operation: string, callsPerRun: ?number,
 *   inputs: ReadonlyArray<{ name: string,
 *   input: ReadonlyArray<Uint8Array> }> }>} What each implementation is
 *   timed doing, with inputs shared by the implementations. A call on the
 *   large input takes a millisecond or more, so each timed run makes one.
 */
const OPERATIONS = Object.freeze([
  operationOf('digest', null, SMALL_SIZES, null),
  operationOf('digest-large', 1, LARGE_SIZES, null),
  operationOf('update-8B', null, SMALL_SIZES, 8),
  operationOf('update-8B-large', 1, LARGE_SIZES, 8),
  operationOf('update-64KiB-large', 1, LARGE_SIZES, 64 * 1024)
]);

/**
 * @typedef {new () => import('#p/BaseHasher').BaseHasher} HasherClass
 *   The constructor of a hasher.
 */

/**
 * Makes the cases for one implementation.
 *
 * @param {string} name The implementation's name, as it appears in the
 *   cases' names.
 * @param {HasherClass} Hasher The implementation.
 * @param {?string} skipped Why the implementation is not available here, or
 *   `null` if it is.
 * @returns {Array<object>} The cases.
 */
function casesOf(name, Hasher, skipped) {
  /**
   * Digests the pieces `count` times.
   *
   * @param {ReadonlyArray<Uint8Array>} pieces The pieces.
   * @param {number} count How many times.
   * @returns {number} The sum of the digests' first bytes, so that the
   *   digesting cannot be optimized away.
   */
  const run = (pieces, count) => {
    let result = 0;
    for (let i = 0; i < count; i++) {
      const hasher = new Hasher();
      for (const piece of pieces) {
        hasher.update(piece);
      }
      result += hasher.digest()[0];
    }
    return result;
  };

  return OPERATIONS.map(({ operation, callsPerRun, inputs }) => {
    const caseName = `sha256-${name}-${operation}`;

    if (skipped !== null) {
      return Object.freeze({ name: caseName, kind: 'call', skipped });
    }

    return Object.freeze({
      name: caseName,
      kind: 'call',
      inputs,
      run,
      ...((callsPerRun === null) ? {} : { callsPerRun })
    });
  });
}

/**
 * @type {ReadonlyArray<object>} The cases.
 */
export const CASES = Object.freeze([
  ...casesOf('node', NodeHasher,
    NodeHasher.isAvailable ? null : '`node:crypto` is not available here'),
  ...casesOf('noble', NobleHasher, null)
]);
