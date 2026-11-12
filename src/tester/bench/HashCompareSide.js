import { SampleSummary } from './SampleSummary.js';

/**
 * One side of the hashing comparison with `labs` (`compare-labs.js`): an
 * implementation's way of making its values from a case's plain data and of
 * hashing one, and its SHA-256 backends, with the measuring that both sides
 * share, so that both are timed by the same code. Each side's entry point
 * (`compare-labs-node.js` for fabrival, `compare-labs-deno.js` for `labs`)
 * makes an instance and prints what {@link #digests} or {@link #times}
 * returns, as JSON; {@link HashCompareSide.mismatchesOf} compares two sides'
 * digests. Runtime-neutral.
 *
 * A time is the median of {@link HashCompareSide.#RUNS} timed runs, each
 * of a fifth of the given time, after a warmup of a quarter of it; a run
 * hashes the case's values in turn, as many times over as fit in it.
 */
export class HashCompareSide {
  /** @type {string} The implementation and runtime, for the report. */
  #runtime;

  /** @type {(data: *) => *} Function that makes a value from plain data. */
  #valueOf;

  /**
   * @type {(value: *) => Uint8Array} Function that hashes a value, giving
   * its digest.
   */
  #digestOf;

  /**
   * @type {ReadonlyArray<{ name: string,
   *   digest: (bytes: Uint8Array) => Uint8Array }>} The SHA-256 backends.
   */
  #backends;

  /**
   * Constructs an instance.
   *
   * @param {object} options The parts.
   * @param {string} options.runtime The implementation and runtime, for the
   *   report.
   * @param {(data: *) => *} options.valueOf Makes a value from plain data.
   * @param {(value: *) => Uint8Array} options.digestOf Hashes a value with
   *   `fid1`, giving the 32-byte digest.
   * @param {ReadonlyArray<{ name: string,
   *   digest: (bytes: Uint8Array) => Uint8Array }>} options.backends The
   *   SHA-256 backends to time, each a one-shot digest.
   */
  constructor({ runtime, valueOf, digestOf, backends }) {
    this.#runtime  = runtime;
    this.#valueOf  = valueOf;
    this.#digestOf = digestOf;
    this.#backends = Object.freeze([...backends]);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Hashes every value of each case.
   *
   * @param {ReadonlyArray<import('./HashCompareCase.js').HashCompareCase>}
   *   cases The cases.
   * @returns {{ runtime: string,
   *   digests: { [name: string]: Array<string> } }} Each case's digests, in
   *   hex, in the order of its values.
   */
  digests(cases) {
    /** @type {{ [name: string]: Array<string> }} */
    const digests = {};

    for (const c of cases) {
      digests[c.name] = c.values.map(
        (d) => HashCompareSide.hexOf(this.#digestOf(this.#valueOf(d))));
    }

    return { runtime: this.#runtime, digests };
  }

  /**
   * Times hashing each case's values, and each backend on each of
   * {@link HashCompareSide.SHA_SIZES}.
   *
   * @param {ReadonlyArray<import('./HashCompareCase.js').HashCompareCase>}
   *   cases The cases.
   * @param {number} time How long to time each, in msec.
   * @returns {{ runtime: string, cases: { [name: string]: number },
   *   backends: { [size: string]: { [backend: string]: number } } }} The
   *   nanoseconds per hash of each case, and per digest of each backend on
   *   each size, by size (`32B`, `1KiB`, `1MiB`) and then by backend.
   */
  times(cases, time) {
    /** @type {{ [name: string]: number }} */
    const caseTimes    = {};
    /** @type {{ [size: string]: { [backend: string]: number } }} */
    const backendTimes = {};

    for (const c of cases) {
      const values = c.values.map((d) => this.#valueOf(d));

      caseTimes[c.name] = HashCompareSide.#nsPer(values.length, time, () => {
        let sink = 0;

        for (const v of values) {
          sink += this.#digestOf(v)[0];
        }

        return sink;
      });
    }

    for (const size of HashCompareSide.SHA_SIZES) {
      const bytes =
        Uint8Array.from({ length: size }, (_unused, i) => (i * 31) & 0xff);
      /** @type {{ [backend: string]: number }} */
      const times = {};

      for (const { name, digest } of this.#backends) {
        times[name] = HashCompareSide.#nsPer(1, time, () => digest(bytes)[0]);
      }

      backendTimes[HashCompareSide.#sizeText(size)] = times;
    }

    return { runtime: this.#runtime, cases: caseTimes, backends: backendTimes };
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<number>} The sizes the backends are timed on. */
  static SHA_SIZES = Object.freeze([32, 1024, 1024 * 1024]);

  /** @type {number} How many timed runs make a time. */
  static #RUNS = 5;

  /**
   * Converts bytes to lowercase hex.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {string} The hex.
   */
  static hexOf(bytes) {
    let result = '';

    for (const b of bytes) {
      result += b.toString(16).padStart(2, '0');
    }

    return result;
  }

  /**
   * Compares two sides' digests, case by case and value by value.
   *
   * @param {{ [name: string]: Array<string> }} first One side's digests,
   *   from {@link #digests}.
   * @param {{ [name: string]: Array<string> }} second The other side's.
   * @returns {Array<string>} A description of each difference (a case one
   *   side lacks, a different count of values, a value whose digests
   *   differ), in case order; empty if the two agree on every value.
   */
  static mismatchesOf(first, second) {
    const result = [];
    const names  =
      [...new Set([...Object.keys(first), ...Object.keys(second)])];

    for (const name of names) {
      const a = first[name];
      const b = second[name];

      if ((a === undefined) || (b === undefined)) {
        result.push(`${name}: hashed on one side only`);
      } else if (a.length !== b.length) {
        result.push(`${name}: ${a.length} values against ${b.length}`);
      } else {
        for (let i = 0; i < a.length; i++) {
          if (a[i] !== b[i]) {
            result.push(`${name}: value ${i}: ${a[i]} against ${b[i]}`);
          }
        }
      }
    }

    return result;
  }

  /**
   * Times a function, which does a given number of units of work per call.
   *
   * @param {number} units How many units each call does.
   * @param {number} time How long to time it, in msec.
   * @param {() => number} fn The function, returning something derived
   *   from its work, so that the work cannot be optimized away.
   * @returns {number} The median of the runs' nanoseconds per unit.
   */
  static #nsPer(units, time, fn) {
    const runTime = time / HashCompareSide.#RUNS;
    const samples = [];
    let   sink    = 0;
    let   end     = performance.now() + (time / 4);

    while (performance.now() < end) {
      sink += fn();
    }

    for (let r = 0; r < HashCompareSide.#RUNS; r++) {
      const start = performance.now();
      let   calls = 0;
      let   now;

      end = start + runTime;

      do {
        sink += fn();
        calls++;
        now = performance.now();
      } while (now < end);

      samples.push(((now - start) * 1e6) / (calls * units));
    }

    if (sink === -1) {
      throw new Error('(unreachable)');
    }

    return SampleSummary.of(samples).median;
  }

  /**
   * Formats a size for a backend's name: in bytes, KiB, or MiB.
   *
   * @param {number} size The size, in bytes.
   * @returns {string} The text.
   */
  static #sizeText(size) {
    if ((size % (1024 * 1024)) === 0) {
      return `${size / (1024 * 1024)}MiB`;
    } else if ((size % 1024) === 0) {
      return `${size / 1024}KiB`;
    }

    return `${size}B`;
  }

  static {
    Object.freeze(this);
  }
}
