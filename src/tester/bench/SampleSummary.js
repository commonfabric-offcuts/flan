/**
 * The summary of a sample of measurements, as the CLI bench (`run-cli.js`)
 * reports each case: the median, which a few runs slowed by other work on
 * the machine do not move far, and the spread, the least and the greatest.
 * Runtime-neutral.
 */
export class SampleSummary {
  /** @type {number} The median. */
  #median;

  /** @type {number} The least measurement. */
  #min;

  /** @type {number} The greatest measurement. */
  #max;

  /** @type {number} How many measurements there are. */
  #count;

  /**
   * Constructs an instance. Use {@link SampleSummary.of} to summarize
   * measurements.
   *
   * @param {number} median The median.
   * @param {number} min The least measurement.
   * @param {number} max The greatest measurement.
   * @param {number} count How many measurements there are.
   */
  constructor(median, min, max, count) {
    this.#median = median;
    this.#min    = min;
    this.#max    = max;
    this.#count  = count;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {number} How many measurements there are. */
  get count() {
    return this.#count;
  }

  /** @returns {number} The greatest measurement. */
  get max() {
    return this.#max;
  }

  /**
   * @returns {number} The median: the middle measurement in order, or the
   * mean of the two middle ones when there is an even number of them.
   */
  get median() {
    return this.#median;
  }

  /** @returns {number} The least measurement. */
  get min() {
    return this.#min;
  }

  //
  // Static members
  //

  /**
   * Summarizes measurements.
   *
   * @param {ReadonlyArray<number>} values The measurements: at least one,
   *   each a finite number.
   * @returns {SampleSummary} The summary.
   */
  static of(values) {
    if (!Array.isArray(values) || (values.length === 0)
        || !values.every((v) => Number.isFinite(v))) {
      throw new Error('`values` must be a non-empty array of finite numbers.');
    }

    const sorted = [...values].sort((a, b) => a - b);
    const count  = sorted.length;
    const middle = Math.floor(count / 2);
    const median = ((count % 2) === 1)
      ? sorted[middle]
      : (sorted[middle - 1] + sorted[middle]) / 2;

    return new SampleSummary(median, sorted[0], sorted[count - 1], count);
  }

  static {
    Object.freeze(this);
  }
}
