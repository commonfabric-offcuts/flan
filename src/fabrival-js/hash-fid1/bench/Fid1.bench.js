/**
 * Benchmark cases for `Fid1`, the default hash algorithm (`.hash`): hashing
 * each generated document's value, read back from its compact FVAL1 text,
 * and reported in megabytes of that text per second, so that hashing a
 * document sits beside writing and reading it; a stream document's values
 * are hashed one by one, as `fvi` hashes each value it reads. Then, by time
 * per call, hashing large `bytes` and `integer` values (1 MiB and 16 MiB),
 * where the cost is per byte of the payload; and, as a memory case, the
 * heap's peak growth while hashing the 16 MiB ones, reported per byte of the
 * payload (the runner's `B/char`). Long runs of holes are hashed by
 * `array-holes-hash`, in `data-model`. No value caches its hash, so each
 * call hashes the value afresh. `scripts/dev-bench` runs them; see
 * `src/tester/bench/`.
 */

import {
  BaseFabricValue, Fabrival, FabricBytes, FabricInteger, Fval1Parser,
  Fval1Stringifier, TwosComplement
} from '@this/fabrival';

// Hashing needs the algorithms registered, which `Fabrival.init()` does, as
// `fvi` does at startup. (Registering is synchronous; the promise is only for
// a fallback hasher, which nothing here uses.)
Fabrival.init();

/** @type {string} The algorithm `.hash` uses. */
const ALGORITHM = BaseFabricValue.DEFAULT_HASH_ALGORITHM;

/**
 * Hashes a value as `.hash` does.
 *
 * @param {BaseFabricValue} value The value.
 * @returns {number} The first byte of the digest, so that the hashing cannot
 *   be optimized away.
 */
function hashOf(value) {
  const hash = /** @type {import('@this/fabrival').FabricHash} */
    (value.hashUsing(ALGORITHM));

  return hash.bytes.value[0];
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
 * A large input: a value whose payload is `length` bytes, made on first use,
 * so that only the inputs a run selects are built.
 */
class Input {
  /** @type {number} The payload's length, in bytes. */
  #length;

  /** @type {(bytes: Uint8Array) => BaseFabricValue} Makes the value. */
  #make;

  /** @type {?BaseFabricValue} The value, once made. */
  #value = null;

  /**
   * Constructs an instance.
   *
   * @param {number} length The payload's length, in bytes.
   * @param {(bytes: Uint8Array) => BaseFabricValue} make Makes the value
   *   from that many pseudo-random bytes.
   */
  constructor(length, make) {
    this.#length = length;
    this.#make   = make;
  }

  /** @returns {number} The payload's length, in bytes. */
  get length() {
    return this.#length;
  }

  /** @returns {BaseFabricValue} The value. */
  get value() {
    this.#value ??= this.#make(bytesOf(this.#length));
    return this.#value;
  }

  static {
    Object.freeze(this);
  }
}

/**
 * Makes a `bytes` value.
 *
 * @param {Uint8Array} bytes The payload.
 * @returns {BaseFabricValue} The value.
 */
function bytesValueOf(bytes) {
  return new FabricBytes(bytes);
}

/**
 * Makes a positive `integer` value whose minimal two's-complement encoding
 * is the given bytes, with the top two bits of the first set to `01` (so
 * that the value is positive and needs every byte).
 *
 * @param {Uint8Array} bytes The payload.
 * @returns {BaseFabricValue} The value.
 */
function integerValueOf(bytes) {
  bytes[0] = (bytes[0] & 0x7f) | 0x40;
  return new FabricInteger(TwosComplement.toBigint(bytes));
}

/** @type {number} One mebibyte. */
const MIB = 1024 * 1024;

/**
 * @type {ReadonlyArray<{ name: string, input: Input }>} The `bytes`
 *   inputs.
 */
const BYTES = Object.freeze([
  Object.freeze({ name: '1MiB', input: new Input(MIB, bytesValueOf) }),
  Object.freeze({ name: '16MiB', input: new Input(16 * MIB, bytesValueOf) })
]);

/**
 * @type {ReadonlyArray<{ name: string, input: Input }>} The `integer`
 *   inputs.
 */
const INTEGERS = Object.freeze([
  Object.freeze({ name: '1MiB', input: new Input(MIB, integerValueOf) }),
  Object.freeze({ name: '16MiB', input: new Input(16 * MIB, integerValueOf) })
]);

/**
 * Makes a call case over large inputs. One call takes milliseconds, so each
 * timed run makes one call.
 *
 * @param {string} name The case's name.
 * @param {ReadonlyArray<{ name: string, input: Input }>} inputs The inputs.
 * @returns {object} The case.
 */
function largeCase(name, inputs) {
  return Object.freeze({
    name,
    kind:        'call',
    callsPerRun: 1,
    inputs,
    run:         (input, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        result += hashOf(input.value);
      }
      return result;
    }
  });
}

/**
 * @type {ReadonlyArray<object>} The cases.
 */
export const CASES = Object.freeze([
  Object.freeze({
    name:    'hash-fid1',
    kind:    'read',
    write:   (v) => Fval1Stringifier.stringify(v, Fval1Stringifier.COMPACT),
    prepare: (text) => [...Fval1Parser.parseStream(text)],
    read:    (values) => {
      let result = 0;
      for (const value of values) {
        result += hashOf(value);
      }
      return result;
    }
  }),
  largeCase('hash-fid1-bytes', BYTES),
  largeCase('hash-fid1-integer', INTEGERS),
  Object.freeze({
    name:    'hash-fid1-memory',
    kind:    'memory',
    inputs:  Object.freeze([
      Object.freeze({ name: 'bytes-16MiB', input: BYTES[1].input }),
      Object.freeze({ name: 'integer-16MiB', input: INTEGERS[1].input })
    ]),
    // The value is made here, before the measuring starts.
    prepare: (input) =>
      Object.freeze({ value: input.value, length: input.length }),
    run:     ({ value, length }, sample) => {
      // Hashing offers no point to sample at partway, so the one sample is
      // taken once the hash is made: a lower bound on the peak, which counts
      // the byte stream's garbage only as far as it is not yet collected.
      const result = hashOf(value);
      sample();
      return (result < 0) ? 0 : length;
    }
  })
]);
