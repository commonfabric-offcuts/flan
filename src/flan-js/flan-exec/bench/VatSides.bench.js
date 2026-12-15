/**
 * Benchmark case for crossing a value from one vat into another
 * (`VatSides.cross()`), as a value does in a call of a vat or of a
 * forwarder: `vat-cross`, over values wide and deep, each holding nothing
 * identity-bearing (data, which crosses as it is) or an `iota` (which
 * crosses as a stand-in, so that what holds it is made again). Each crossing
 * after the first finds the stand-ins already made, as a value crossing
 * again does. It reports nanoseconds per crossing. `scripts/dev-bench` runs
 * it; see `src/tester/bench/`.
 */

import {
  FabricArray, FabricInt, FabricRecord, FabricString, IotaFactory
} from '@this/data-model';

import { VatSides } from '#p/VatSides';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/** @type {number} How many records a wide value holds. */
const WIDTH = 1000;

/** @type {number} How many arrays deep a deep value nests. */
const DEPTH = 500;

/** @type {import('#p/VatSides').VatSide} The vat the values are of. */
const FROM = VatSides.of(new IotaFactory());

/** @type {import('#p/VatSides').VatSide} The vat they cross into. */
const TO = VatSides.of(new IotaFactory());

/**
 * Makes a wide value: an array of records, each holding an `int`, a
 * `string`, an array of `int`s, and, if asked, an `iota`.
 *
 * @param {boolean} identity Whether each record holds an `iota`.
 * @returns {FabricArray} The value.
 */
function wideOf(identity) {
  const records = [];

  for (let i = 0; i < WIDTH; i++) {
    records.push(new FabricRecord([
      ['count', new FabricInt(BigInt(i))],
      ['name', new FabricString(`record ${i}`)],
      ['sizes', new FabricArray([1n, 2n, 3n].map((n) => new FabricInt(n)))],
      ...(identity ? [['who', FROM.iotaFactory.makeIota()]] : [])
    ]));
  }

  return new FabricArray(records);
}

/**
 * Makes a deep value: arrays nested {@link DEPTH} deep, each holding an
 * `int` and the next, around an `int` or, if asked, an `iota`.
 *
 * @param {boolean} identity Whether the innermost value is an `iota`.
 * @returns {BaseFabricValue} The value.
 */
function deepOf(identity) {
  /** @type {BaseFabricValue} */
  let result = identity ? FROM.iotaFactory.makeIota() : new FabricInt(0n);

  for (let i = 0; i < DEPTH; i++) {
    result = new FabricArray([new FabricInt(BigInt(i)), result]);
  }

  return result;
}

/**
 * @type {ReadonlyArray<{ name: string, input: BaseFabricValue }>} The
 * values crossed, each made on first use.
 */
const INPUTS = Object.freeze([
  ['data-wide', () => wideOf(false)],
  ['identity-wide', () => wideOf(true)],
  ['data-deep', () => deepOf(false)],
  ['identity-deep', () => deepOf(true)]
].map(([name, make]) => {
  /** @type {?BaseFabricValue} */
  let input = null;

  return Object.freeze({
    name: /** @type {string} */ (name),
    get input() {
      input ??= /** @type {() => BaseFabricValue} */ (make)();
      return input;
    }
  });
}));

/** @type {ReadonlyArray<object>} The cases. */
export const CASES = Object.freeze([
  Object.freeze({
    name:        'vat-cross',
    kind:        'call',
    callsPerRun: 10,
    inputs:      INPUTS,
    run:         (/** @type {BaseFabricValue} */ input,
        /** @type {number} */ count) => {
      let result = 0;

      for (let i = 0; i < count; i++) {
        result += (VatSides.cross(input, FROM, TO) === input) ? 0 : 1;
      }

      return result;
    }
  })
]);
