/**
 * Benchmark cases for records, by time per call: reading one record from
 * FVAL1, FVJ1, and JSON, with its keys in code point order (as every writer
 * writes them) and in a shuffled order; looking a property up, through the
 * library (`getElseNull()`) and as a Flan bracket form (`value["key"]`), at the
 * first key, at the last, and at a key that is absent; comparing two records
 * that are equal, and two that differ only in the value of the last key; and,
 * at sizes up to a million properties, so that how the cost scales shows,
 * reading, writing, and hashing one record. Each record's keys are a letter
 * and a zero-padded number (`k0000042`), and its values small integers.
 * `scripts/dev-bench` runs them; see `src/tester/bench/`.
 */

import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { Fvj1Parser } from '@this/codec-fvj1';
import { JsonParser } from '@this/codec-json';
import { Flan } from '@this/flan';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { Fid1 } from '@this/hash-fid1';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricRecord} FabricRecord */
/** @typedef {import('@this/data-model').FabricString} FabricString */

// The hash case needs `fid1` registered, which `Flan.init()` does.
// (Registering is synchronous; the promise is only for a fallback hasher,
// which nothing here uses.)
Flan.init();

/**
 * Makes the key at an index of a record of a given size.
 *
 * @param {number} i The index.
 * @param {number} size The record's size.
 * @returns {string} The key.
 */
function keyAt(i, size) {
  return `k${String(i).padStart(String(size).length, '0')}`;
}

/**
 * Makes the indices `0` through `size - 1` in a shuffled order, the same
 * order every time (by a fixed linear congruential sequence).
 *
 * @param {number} size How many.
 * @returns {Array<number>} The indices.
 */
function shuffled(size) {
  const result = Array.from({ length: size }, (_unused, i) => i);
  let   seed   = 12345;

  for (let i = size - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;

    const j   = seed % (i + 1);
    const was = result[i];

    result[i] = result[j];
    result[j] = was;
  }

  return result;
}

/**
 * A record of a given size, with its keys in code point order or shuffled:
 * its texts, its value, two other values (one equal to it, and one that
 * differs in the value of the last key), and keys to look up, each made on
 * first use, so that only what a run selects is built.
 */
class RecordInput {
  /** @type {number} The count of properties. */
  #size;

  /** @type {boolean} Whether the text has its keys in code point order. */
  #sorted;

  /** @type {?string} The FVAL1 text, once made. */
  #fval1 = null;

  /** @type {?string} The JSON text, once made. */
  #json = null;

  /** @type {?string} The FVJ1 text, once made. */
  #fvj1 = null;

  /** @type {?*} The value, once made. */
  #value = null;

  /**
   * Constructs an instance.
   *
   * @param {number} size The count of properties.
   * @param {boolean} sorted Whether the text has its keys in code point
   *   order.
   */
  constructor(size, sorted) {
    this.#size   = size;
    this.#sorted = sorted;
  }

  /** @returns {string} The FVAL1 text. */
  get fval1() {
    this.#fval1 ??= this.#text((key, i) => `${key}:${i}`);
    return this.#fval1;
  }

  /** @returns {string} The FVJ1 text: the JSON text, with its prefix. */
  get fvj1() {
    this.#fvj1 ??= `fvj1:${this.json}`;
    return this.#fvj1;
  }

  /** @returns {string} The JSON text. */
  get json() {
    this.#json ??= this.#text((key, i) => `"${key}":${i}`);
    return this.#json;
  }

  /** @returns {*} The value, read from the FVAL1 text. */
  get value() {
    this.#value ??= Fval1Parser.parseOne(this.fval1);
    return this.#value;
  }

  /**
   * Makes a key to look up, as a string of its own (read from text), not
   * the one the record holds.
   *
   * @param {string} which `first`, `last`, or `miss` (a key the record does
   *   not have, which sorts between the last two).
   * @returns {string} The key.
   */
  lookupKey(which) {
    const size = this.#size;
    let   key;

    if (which === 'first') {
      key = keyAt(0, size);
    } else if (which === 'last') {
      key = keyAt(size - 1, size);
    } else {
      key = `${keyAt(Math.max(size - 2, 0), size)}x`;
    }

    return /** @type {FabricString} */ (Fval1Parser.parseOne(`"${key}"`))
      .value;
  }

  /**
   * Reads another value equal to this one, or one which differs from it in
   * the value of the last key.
   *
   * @param {boolean} equal Whether it is to be equal.
   * @returns {*} The value.
   */
  other(equal) {
    const size = this.#size;

    return Fval1Parser.parseOne(this.#text((key, i) =>
      `${key}:${(!equal && (i === (size - 1))) ? -1 : i}`));
  }

  /**
   * Makes a text of the record.
   *
   * @param {(key: string, i: number) => string} propertyText Function that
   *   makes the text of the property at an index.
   * @returns {string} The text.
   */
  #text(propertyText) {
    const size    = this.#size;
    const order   = this.#sorted
      ? Array.from({ length: size }, (_unused, i) => i)
      : shuffled(size);
    const pieces  = ['{'];

    for (let at = 0; at < size; at++) {
      const i = order[at];

      pieces.push((at === 0) ? '' : ',', propertyText(keyAt(i, size), i));
    }

    pieces.push('}');

    return pieces.join('');
  }

  static {
    Object.freeze(this);
  }
}

/**
 * Gets the size of a value read as a record.
 *
 * @param {BaseFabricValue} value The value, a record.
 * @returns {number} Its size.
 */
function sizeOf(value) {
  return /** @type {FabricRecord} */ (value).size;
}

/**
 * Makes the name of a size, as an input's name has it.
 *
 * @param {number} size The size.
 * @returns {string} The name.
 */
function sizeName(size) {
  const power = Math.log2(size);

  if (Number.isInteger(power) && (power >= 14)) {
    return `2^${power}`;
  } else if (size >= 1000) {
    return `${size / 1000}k`;
  }

  return String(size);
}

/** @type {ReadonlyArray<number>} The ordinary sizes. */
const SIZES = Object.freeze([1, 3, 10, 100, 10_000]);

/** @type {ReadonlyArray<number>} The large sizes. */
const LARGE_SIZES = Object.freeze([2 ** 14, 2 ** 16, 2 ** 20]);

/** @type {Map<string, RecordInput>} Every input made, by size and order. */
const RECORDS = new Map();

/**
 * Gets the input of a size and order, making it the first time.
 *
 * @param {number} size The size.
 * @param {boolean} sorted Whether the keys are in code point order.
 * @returns {RecordInput} The input.
 */
function recordOf(size, sorted) {
  const name = `${sorted ? 'sorted' : 'unsorted'}-${size}`;
  let   result = RECORDS.get(name);

  if (result === undefined) {
    result = new RecordInput(size, sorted);
    RECORDS.set(name, result);
  }

  return result;
}

/**
 * Makes the inputs of a reading case: each size, sorted and shuffled.
 *
 * @param {ReadonlyArray<number>} sizes The sizes.
 * @returns {ReadonlyArray<{ name: string, input: RecordInput }>} The inputs.
 */
function readInputs(sizes) {
  return Object.freeze(sizes.flatMap((size) => [true, false].map((sorted) =>
    Object.freeze({
      name:  `${sorted ? 'sorted' : 'unsorted'}-${sizeName(size)}`,
      input: recordOf(size, sorted)
    }))));
}

/**
 * Makes a call case that does one operation per call, returning something
 * derived from the result.
 *
 * @param {string} name The case's name.
 * @param {number} callsPerRun How many calls each timed run makes.
 * @param {ReadonlyArray<{ name: string, input: * }>} inputs The inputs.
 * @param {(input: *) => number} call Does the operation once.
 * @returns {object} The case.
 */
function callCase(name, callsPerRun, inputs, call) {
  return Object.freeze({
    name,
    kind:   'call',
    callsPerRun,
    inputs,
    run:    (input, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        result += call(input);
      }
      return result;
    }
  });
}

/**
 * Makes the inputs of a lookup case: for each size, the record with a key to
 * look up, at each of the given places.
 *
 * @param {ReadonlyArray<number>} sizes The sizes.
 * @param {ReadonlyArray<string>} places The places, each `first`, `last`, or
 *   `miss`.
 * @param {(record: RecordInput, key: string) => *} make Makes the input
 *   from the record and the key.
 * @returns {ReadonlyArray<{ name: string, input: * }>} The inputs, each
 *   made on first use.
 */
function lookupInputs(sizes, places, make) {
  return Object.freeze(sizes.flatMap((size) => places.map((place) => {
    let input = null;

    return Object.freeze({
      name: `${sizeName(size)}-${place}`,
      get input() {
        if (input === null) {
          const record = recordOf(size, true);

          input = make(record, record.lookupKey(place));
        }

        return input;
      }
    });
  })));
}

/**
 * Makes the inputs of the equality case: for each size, the record and
 * another value, equal to it or differing in the value of the last key.
 *
 * @param {ReadonlyArray<number>} sizes The sizes.
 * @returns {ReadonlyArray<{ name: string, input: * }>} The inputs, each
 *   made on first use.
 */
function equalsInputs(sizes) {
  return Object.freeze(sizes.flatMap((size) => [true, false].map((equal) => {
    let input = null;

    return Object.freeze({
      name: `${sizeName(size)}-${equal ? 'equal' : 'unequal-last'}`,
      get input() {
        if (input === null) {
          const record = recordOf(size, true);

          input = { a: record.value, b: record.other(equal) };
        }

        return input;
      }
    });
  })));
}

/**
 * Makes the inputs of a case over the large sizes, sorted.
 *
 * @returns {ReadonlyArray<{ name: string, input: RecordInput }>} The inputs.
 */
function largeInputs() {
  return Object.freeze(LARGE_SIZES.map((size) => Object.freeze({
    name:  `sorted-${sizeName(size)}`,
    input: recordOf(size, true)
  })));
}

/** @type {ReadonlyArray<number>} The sizes of the lookup cases. */
const LOOKUP_SIZES = Object.freeze([...SIZES, 2 ** 16, 2 ** 20]);

/**
 * @type {ReadonlyArray<object>} The cases.
 */
export const CASES = Object.freeze([
  callCase('record-read-fval1', 10, readInputs(SIZES),
    (input) => sizeOf(Fval1Parser.parseOne(input.fval1))),
  callCase('record-read-fvj1', 10, readInputs(SIZES),
    (input) => sizeOf(Fvj1Parser.parseOne(input.fvj1))),
  callCase('record-read-json', 10, readInputs(SIZES),
    (input) => sizeOf(JsonParser.parseOne(input.json))),
  callCase('record-lookup', 1000,
    lookupInputs(LOOKUP_SIZES, ['first', 'last', 'miss'],
      (record, key) => ({ value: record.value, key })),
    ({ value, key }) => ((value.getElseNull(key) === null) ? 0 : 1)),
  callCase('record-lookup-bracket', 1000,
    lookupInputs(LOOKUP_SIZES, ['first', 'last'], (record, key) => ({
      expression: coreVat.prepareExpression(
        FlanParser.parseExpression(`value["${key}"]`)),
      env:        coreVat.globalEnvironment.with('value', record.value)
    })),
    ({ expression, env }) => expression.evaluate(env).typeName.length),
  callCase('record-equals', 10, equalsInputs(SIZES),
    ({ a, b }) => (a.equals(b) ? 1 : 0)),
  callCase('record-large-read-fval1', 1, readInputs(LARGE_SIZES),
    (input) => sizeOf(Fval1Parser.parseOne(input.fval1))),
  callCase('record-large-write-fval1', 1, largeInputs(),
    (input) => Fval1Stringifier.stringify(
      input.value, Fval1Stringifier.COMPACT).length),
  callCase('record-large-hash', 1, largeInputs(),
    (input) => Fid1.digestOf(input.value)[0])
]);
