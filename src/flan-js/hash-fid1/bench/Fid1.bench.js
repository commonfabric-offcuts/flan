/**
 * Benchmark cases for `Fid1`, the `fid1` hash algorithm (`.hash(@fid1)`):
 * hashing each generated document's value, read back from its compact FVAL1
 * text, and reported in megabytes of that text per second, so that hashing a
 * document sits beside writing and reading it; a stream document's values
 * are hashed one by one, as `fvi` hashes each value it reads. Then, by time
 * per call, hashing large `blob` and `int` values (1 MiB and 16 MiB) and a
 * large `string` (16 MiB of ASCII characters), where the cost is per byte of
 * the payload; and, as a memory case, the heap's peak growth while hashing
 * the 16 MiB ones, reported per byte of the payload (the runner's
 * `B/char`). Then, by time per value hashed, strings
 * (`hash-fid1-strings`: short and long, of ASCII, of other characters, and
 * with unpaired surrogates) and values of a few shapes
 * (`hash-fid1-values`: the shapes of `labs`' own hashing bench, a float, a
 * record holding a value of every type JSON has no form for and pickles
 * under the standard pickle tags, and an array of the FVJ1 temporal values,
 * read from FVJ1 text). Long runs of holes are hashed by
 * `array-holes-hash`, in `data-model`. No value caches
 * its hash, so each call hashes the value afresh. `scripts/dev-bench` runs
 * them; see `src/tester/bench/`.
 */

import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { Fvj1Parser } from '@this/codec-fvj1';
import {
  BaseFabricValue, FabricArray, FabricBlob, FabricBoolean, FabricFloat,
  FabricHash, FabricInt, FabricNull, FabricPickle, FabricQuant, FabricRecord,
  FabricString, FabricSymbol, FabricUndefined
} from '@this/data-model';
import { Flan } from '@this/flan';
import { Base64Url, TwosComplement } from '@this/util';

// Hashing needs the algorithms registered, which `Flan.init()` does, as
// `fvi` does at startup. (Registering is synchronous; the promise is only for
// a fallback hasher, which nothing here uses.)
Flan.init();

/** @type {string} The algorithm's name. */
const ALGORITHM = 'fid1';

/**
 * Hashes a value as `.hash(@fid1)` does.
 *
 * @param {BaseFabricValue} value The value.
 * @returns {number} The first byte of the digest, so that the hashing cannot
 *   be optimized away.
 */
function hashOf(value) {
  const hash = /** @type {import('@this/data-model').FabricHash} */
    (value.hash(ALGORITHM));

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
 * A large input: a value whose payload is `length` bytes, made on first use,
 * so that only the inputs a run selects are built.
 */
class Input {
  /** @type {number} The payload's length, in bytes. */
  #length;

  /**
   * @type {(bytes: Uint8Array) => BaseFabricValue} Function that makes the
   * value.
   */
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
 * Makes a `blob` value.
 *
 * @param {Uint8Array} bytes The payload.
 * @returns {BaseFabricValue} The value.
 */
function blobOf(bytes) {
  return new FabricBlob(bytes);
}

/**
 * Makes a positive `int` value whose minimal two's-complement encoding
 * is the given bytes, with the top two bits of the first set to `01` (so
 * that the value is positive and needs every byte).
 *
 * @param {Uint8Array} bytes The payload.
 * @returns {BaseFabricValue} The value.
 */
function intOf(bytes) {
  bytes[0] = (bytes[0] & 0x7f) | 0x40;
  return new FabricInt(TwosComplement.toBigint(bytes));
}

/**
 * Makes a `string` value of as many ASCII letters as there are bytes, so
 * that its UTF-8 form is that many bytes.
 *
 * @param {Uint8Array} bytes The pseudo-random bytes the letters are made
 *   from.
 * @returns {BaseFabricValue} The value.
 */
function stringOf(bytes) {
  const pieces = [];

  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = 0x61 + (bytes[i] % 26);
  }

  for (let start = 0; start < bytes.length; start += 8192) {
    pieces.push(String.fromCharCode(...bytes.subarray(start, start + 8192)));
  }

  return new FabricString(pieces.join(''));
}

/** @type {number} One mebibyte. */
const MIB = 1024 * 1024;

/**
 * @type {ReadonlyArray<{ name: string, input: Input }>} The `blob`
 *   inputs.
 */
const BLOBS = Object.freeze([
  Object.freeze({ name: '1MiB', input: new Input(MIB, blobOf) }),
  Object.freeze({ name: '16MiB', input: new Input(16 * MIB, blobOf) })
]);

/**
 * @type {ReadonlyArray<{ name: string, input: Input }>} The `int`
 *   inputs.
 */
const INTS = Object.freeze([
  Object.freeze({ name: '1MiB', input: new Input(MIB, intOf) }),
  Object.freeze({ name: '16MiB', input: new Input(16 * MIB, intOf) })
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
 * Converts plain JS data to a value, as the benchmark documents are: a
 * number becomes a `float`, an array an `array` (holes kept), and an object a
 * `record`.
 *
 * @param {*} data The data.
 * @returns {BaseFabricValue} The value.
 */
function valueOf(data) {
  if (data === null) {
    return FabricNull.INSTANCE;
  }

  switch (typeof data) {
    case 'boolean': {
      return FabricBoolean.from(data);
    }

    case 'number': {
      return new FabricFloat(data);
    }

    case 'string': {
      return new FabricString(data);
    }
  }

  if (Array.isArray(data)) {
    return new FabricArray(data.map(valueOf));
  }

  return new FabricRecord(
    Object.entries(data).map(([k, v]) => [k, valueOf(v)]));
}

/**
 * Joins words, cycling through a list, into text of about a given length,
 * never ending in the first half of a surrogate pair.
 *
 * @param {ReadonlyArray<string>} words The words.
 * @param {number} length The length, in code units, at most.
 * @returns {string} The text.
 */
function textOf(words, length) {
  let result = '';

  for (let i = 0; result.length < length; i++) {
    result += `${words[i % words.length]} `;
  }

  const last = result.charCodeAt(length - 1);

  return result.slice(0,
    ((last >= 0xd800) && (last <= 0xdbff)) ? (length - 1) : length);
}

/**
 * Makes an input of values, made on first use.
 *
 * @param {string} name The input's name.
 * @param {() => Array<*>} make Makes the plain data or values.
 * @returns {{ name: string, input: { values: Array<BaseFabricValue> } }}
 *   The input.
 */
function valuesInput(name, make) {
  let values = null;

  return Object.freeze({
    name,
    input: {
      get values() {
        values ??= make().map(
          (d) => ((d instanceof BaseFabricValue) ? d : valueOf(d)));
        return values;
      }
    }
  });
}

/**
 * @type {ReadonlyArray<{ name: string,
 *   input: { values: Array<BaseFabricValue> } }>} The string inputs: a
 *   thousand short strings (at most 64 bytes, so written into the stream
 *   directly), or one long one (about 12k code units, so hashed on its own),
 *   of each kind.
 */
const STRINGS = Object.freeze([
  valuesInput('short-ascii', () => Array.from({ length: 1000 },
    (_unused, i) => textOf([`w${i}`, 'alpha', 'beta', 'gamma'], 20))),
  valuesInput('short-nonascii', () => Array.from({ length: 1000 },
    (_unused, i) => textOf([`w${i}`, 'ålpha', 'βeta', '€uro'], 16))),
  valuesInput('long-ascii',
    () => [textOf(['lorem', 'ipsum', 'dolor', 'sit', 'amet'], 12_000)]),
  valuesInput('long-nonascii',
    () => [textOf(['lörem', 'ípsum', 'dolor', 'sít', '\u{1f600}'], 12_000)]),
  valuesInput('long-lone-surrogates', () =>
    [textOf(['lorem', 'ip\ud800sum', 'dolor', 'sit', '\udc00amet'], 12_000)])
]);

/**
 * Makes the shapes of the Common Fabric `labs` project's hashing bench: its
 * medium object and large tree. Adapted from `labs`
 * `base/data-model/bench/hashing.bench.ts` (0BSD).
 *
 * @returns {{ medium: object, tree: object }} The plain data.
 */
function labsShapes() {
  const medium = {};

  for (let i = 0; i < 15; i++) {
    medium[`key_${i}`] = {
      value:  `value_${i}`,
      count:  i * 10,
      nested: { a: i, b: `nested_${i}`, flag: (i % 2) === 0 }
    };
  }

  const treeOf = (depth) => {
    if (depth === 0) {
      return { leaf: true, value: 42.5, label: 'leaf-node' };
    }

    const children = {};

    for (let i = 0; i < 3; i++) {
      children[`child_${i}`] = treeOf(depth - 1);
    }

    return { depth, children };
  };

  return { medium, tree: treeOf(6) };
}

/**
 * Makes the FVJ1 text of an array of the four temporal values, a thousand of
 * them in turn, of up to twelve bytes of state each: the same text in every
 * build, whatever value it reads as there.
 *
 * @returns {string} The text.
 */
function fvj1TemporalText() {
  const tags  = ['EpochNsec@1', 'EpochDay@1', 'DurationNsec@1', 'DurationDay@1'];
  const items = [];

  for (let i = 0; i < 1000; i++) {
    const value = BigInt(i * 7919) ** BigInt(1 + (i % 4));
    const state = Base64Url.encode(
      TwosComplement.fromBigint((i % 2) ? -value : value));

    items.push(`{"/${tags[i % 4]}":"${state}"}`);
  }

  return `fvj1:[${items.join(',')}]`;
}

/**
 * Makes a record holding a value of each type that JSON has no form for (two
 * `quant`s, under standard quant units, which `fid1` hashes in forms of their
 * own), and a pickle under each of the standard pickle tags, `KeyPair@1`
 * and `Unavailable@1`.
 *
 * @returns {BaseFabricValue} The value.
 */
function mixedValue() {
  const blob =
    new FabricBlob(Uint8Array.from({ length: 32 }, (_unused, i) => i));
  const holes    = new FabricArray.Builder();
  const pickle   = (tag, payload) =>
    new FabricPickle(new FabricSymbol(tag), payload);

  holes.addElement(new FabricInt(1n));
  holes.addHoles(1000);
  holes.addElement(FabricUndefined.INSTANCE);

  return new FabricRecord([
    ['blob', blob],
    ['durationDay', new FabricQuant(
      new FabricSymbol('durationDay'), new FabricInt(7n))],
    ['epochNsec', new FabricQuant(new FabricSymbol('epochNsec'),
      new FabricInt(1_700_000_000_000_000_000n))],
    ['hash', new FabricHash(new FabricSymbol('fid1'), blob)],
    ['holes', holes.build()],
    ['pickle', pickle('Point@1', valueOf({ x: 1, y: 2 }))],
    ['int', new FabricInt(2n ** 100n)],
    ['KeyPair@1', pickle('KeyPair@1', new FabricRecord([
      ['algorithm', new FabricString('Ed25519')],
      ['privateKey', blob],
      ['publicKey', blob]
    ]))],
    ['symbol', new FabricSymbol('com.example.Thing@2')],
    ['Unavailable@1', pickle('Unavailable@1', new FabricRecord([
      ['errorKind', new FabricString('network')],
      ['message', new FabricString('timed out')],
      ['reason', new FabricString('error')]
    ]))]
  ]);
}

/**
 * @type {ReadonlyArray<{ name: string,
 *   input: { values: Array<BaseFabricValue> } }>} The value inputs.
 */
const VALUES = Object.freeze([
  valuesInput('small-record', () =>
    [{ name: 'Alice', age: 30, active: true, score: 95.5, tag: null }]),
  valuesInput('medium-record', () => [labsShapes().medium]),
  valuesInput('large-tree', () => [labsShapes().tree]),
  valuesInput('float', () => [42.5]),
  valuesInput('mixed', () => [mixedValue()]),
  valuesInput('temporal', () => [Fvj1Parser.parseOne(fvj1TemporalText())])
]);

/**
 * @type {ReadonlyArray<{ name: string, input: Input }>} The large `string`
 *   input.
 */
const LARGE_STRINGS = Object.freeze([
  Object.freeze({ name: '16MiB', input: new Input(16 * MIB, stringOf) })
]);

/**
 * Makes a call case over inputs of values, each call hashing the next value
 * of the input.
 *
 * @param {string} name The case's name.
 * @param {ReadonlyArray<{ name: string,
 *   input: { values: Array<BaseFabricValue> } }>} inputs The inputs.
 * @returns {object} The case.
 */
function valuesCase(name, inputs) {
  return Object.freeze({
    name,
    kind:   'call',
    inputs,
    run:    ({ values }, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        result += hashOf(values[i % values.length]);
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
  largeCase('hash-fid1-blobs', BLOBS),
  largeCase('hash-fid1-ints', INTS),
  largeCase('hash-fid1-large-strings', LARGE_STRINGS),
  valuesCase('hash-fid1-strings', STRINGS),
  valuesCase('hash-fid1-values', VALUES),
  Object.freeze({
    name:    'hash-fid1-memory',
    kind:    'memory',
    inputs:  Object.freeze([
      Object.freeze({ name: 'blob-16MiB', input: BLOBS[1].input }),
      Object.freeze({ name: 'int-16MiB', input: INTS[1].input }),
      Object.freeze({ name: 'string-16MiB', input: LARGE_STRINGS[0].input })
    ]),
    // We make the value here, before the measuring starts.
    prepare: (input) =>
      Object.freeze({ value: input.value, length: input.length }),
    run:     ({ value, length }, sample) => {
      // Hashing offers no point to sample at partway, so we take the one
      // sample once the hash is made: a lower bound on the peak, which counts
      // the byte stream's garbage only as far as it is not yet collected.
      const result = hashOf(value);
      sample();
      return (result < 0) ? 0 : length;
    }
  })
]);
