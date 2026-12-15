/**
 * Benchmark cases for arrays with holes, which `FabricArray` holds sparsely:
 * reading one (FVAL1 and FVJ1), writing it (FVAL1 and FVJ1), and hashing it
 * (`fid1`), by time per call; reading one with a long run of holes by
 * memory, which should not grow with the run; and reading one of many
 * elements by the memory it retains per element, with many short runs or
 * with none. The inputs are an array of
 * two elements around one long run, at several lengths up to the most an
 * array holds, and one with the run at its end, so that how the cost scales
 * with the length shows (it should not); and arrays of many elements, each
 * after a short run, after a long one, or after none, so that the cost per
 * element and run shows. Every case starts from text and uses only the
 * codecs' and the hash's entry points. `scripts/dev-bench` runs them; see
 * `src/tester/bench/`.
 */

import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { Fvj1Parser, Fvj1Stringifier } from '@this/codec-fvj1';
import { FabricArray } from '@this/data-model';
import { Flan } from '@this/flan';
import { Fid1 } from '@this/hash-fid1';

// The hash case needs `fid1` registered, which `Flan.init()` does.
// (Registering is synchronous; the promise is only for a fallback hasher,
// which nothing here uses.)
Flan.init();

/**
 * Makes the FVAL1 text of an array of `count` integers, each after a run of
 * `holes` holes (none if `0`).
 *
 * @param {number} count The count of elements.
 * @param {number} holes The length of each run.
 * @returns {string} The text.
 */
function runsText(count, holes) {
  const items = [];

  for (let i = 0; i < count; i++) {
    if (holes !== 0) {
      items.push(`hole * ${holes}`);
    }
    items.push(String(i));
  }

  return `[${items.join(', ')}]`;
}

/**
 * An input: its FVAL1 text, and (made on first use, so that only the inputs
 * a run selects are built) the value and its FVJ1 text.
 */
class Input {
  /** @type {string} The FVAL1 text. */
  #text;

  /** @type {?*} The value, once made. */
  #value = null;

  /** @type {?string} The FVJ1 text, once made. */
  #fvj1 = null;

  /**
   * Constructs an instance.
   *
   * @param {string} text The FVAL1 text.
   */
  constructor(text) {
    this.#text = text;
  }

  /** @returns {string} The FVAL1 text. */
  get text() {
    return this.#text;
  }

  /** @returns {*} The value. */
  get value() {
    this.#value ??= Fval1Parser.parseOne(this.#text);
    return this.#value;
  }

  /** @returns {string} The FVJ1 text. */
  get fvj1() {
    this.#fvj1 ??= Fvj1Stringifier.stringify(this.value);
    return this.#fvj1;
  }

  static {
    Object.freeze(this);
  }
}

/**
 * @type {ReadonlyArray<{ name: string, input: Input }>} The inputs with one
 *   long run: `[1, hole * <n - 2>, 2]` for each length `n`, and one with the
 *   run at the end, `[1, hole * <n - 1>]`.
 */
const LONG_RUNS = Object.freeze([
  { name: 'run-2^16', length: 2 ** 16 },
  { name: 'run-2^20', length: 2 ** 20 },
  { name: 'run-2^24', length: 2 ** 24 },
  { name: 'run-2^32-1', length: (2 ** 32) - 1 }
].map(({ name, length }) => Object.freeze({
  name, input: new Input(`[1, hole * ${length - 2}, 2]`)
})).concat([Object.freeze({
  name: 'run-at-end-2^24', input: new Input(`[1, hole * ${(2 ** 24) - 1}]`)
})]));

/**
 * @type {ReadonlyArray<{ name: string, input: Input }>} The inputs with many
 *   elements: each after a short run, each after a run long enough that V8
 *   stores the array as a dictionary (V8 14.6, Node 26, 2026), and none
 *   after any run.
 */
const MANY_RUNS = Object.freeze([
  { name: 'runs-3x10k', count: 10_000, holes: 3 },
  { name: 'runs-3x40k', count: 40_000, holes: 3 },
  { name: 'runs-5000x10k', count: 10_000, holes: 5000 },
  { name: 'dense-40k', count: 40_000, holes: 0 }
].map(({ name, count, holes }) => Object.freeze({
  name, input: new Input(runsText(count, holes))
})));

/**
 * @type {ReadonlyArray<{ name: string, input: Input }>} Every input, for the
 *   cases that time a call.
 */
const INPUTS = Object.freeze([...LONG_RUNS, ...MANY_RUNS]);

/**
 * Makes a call case: one per operation, over every input. A long run's call
 * takes microseconds, and the slowest input's a few milliseconds, so each
 * timed run makes ten calls.
 *
 * @param {string} name The case's name.
 * @param {(input: Input) => number} call Does the operation once, returning
 *   something derived from the result.
 * @returns {object} The case.
 */
function callCase(name, call) {
  return Object.freeze({
    name,
    kind:        'call',
    callsPerRun: 10,
    inputs:      INPUTS,
    run:         (input, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        result += call(input);
      }
      return result;
    }
  });
}

/**
 * @type {ReadonlyArray<object>} The cases.
 */
export const CASES = Object.freeze([
  callCase('array-holes-read-fval1',
    (input) => Fval1Parser.parseOne(input.text).length),
  callCase('array-holes-read-fvj1',
    (input) => Fvj1Parser.parseOne(input.fvj1).length),
  callCase('array-holes-write-fval1',
    (input) => Fval1Stringifier.stringify(
      input.value, Fval1Stringifier.COMPACT).length),
  callCase('array-holes-write-fvj1',
    (input) => Fvj1Stringifier.stringify(input.value).length),
  callCase('array-holes-hash',
    (input) => Fid1.digestOf(input.value)[0]),
  Object.freeze({
    name:   'array-holes-read-memory',
    kind:   'memory',
    inputs: Object.freeze([LONG_RUNS[2], LONG_RUNS[4]]),
    run:    (input, sample) => {
      const value = Fval1Parser.parseOne(input.text);
      sample();
      return (value === null) ? 0 : input.text.length;
    }
  }),
  Object.freeze({
    name:     'array-holes-many-memory',
    kind:     'memory',
    unit:     'value',
    retained: true,
    inputs:   Object.freeze([MANY_RUNS[1], MANY_RUNS[3]]),
    run:      (input, sample, keep) => {
      const value = Fval1Parser.parseOne(input.text);
      sample();
      keep(value);
      return (value instanceof FabricArray) ? value.size : 0;
    }
  })
]);
