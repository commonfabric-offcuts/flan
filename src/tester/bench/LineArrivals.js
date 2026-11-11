/**
 * When each line of a process's output arrived, as the CLI bench's latency
 * case (`run-cli.js`) records it: the output is given in chunks as they are
 * read, each with the time it was read, and a line counts as arrived when
 * the chunk holding its end does. Runtime-neutral: the times are whatever
 * clock the caller reads.
 *
 * An instance is stateful, accumulating the arrivals.
 */
export class LineArrivals {
  /** @type {Array<number>} The arrival time of each line so far, in order. */
  #times = [];

  /**
   * Constructs an instance, with no lines arrived.
   */
  constructor() {
    Object.freeze(this);
  }

  /** @returns {number} How many lines have arrived. */
  get count() {
    return this.#times.length;
  }

  /**
   * Notes a chunk of output.
   *
   * @param {string} text The chunk.
   * @param {number} time When it was read.
   */
  add(text, time) {
    let at = text.indexOf('\n');

    while (at !== -1) {
      this.#times.push(time);
      at = text.indexOf('\n', at + 1);
    }
  }

  /**
   * Gets when a line arrived.
   *
   * @param {number} index The line's index, from `0`.
   * @returns {?number} When it arrived, or `null` if it has not.
   */
  timeOf(index) {
    return this.#times[index] ?? null;
  }

  /**
   * Gets the delays between when each of some inputs was written and when
   * its line of output arrived, given that each input makes one line.
   *
   * @param {ReadonlyArray<number>} writeTimes When each input was written,
   *   in order, by the same clock as the arrivals.
   * @param {number} [skip] How many lines come before the first input's (the
   *   lines of inputs not being timed).
   * @returns {Array<?number>} Each input's delay, or `null` for an input
   *   whose line has not arrived.
   */
  delaysOf(writeTimes, skip = 0) {
    return writeTimes.map((written, i) => {
      const arrived = this.timeOf(skip + i);
      return (arrived === null) ? null : (arrived - written);
    });
  }

  static {
    Object.freeze(this);
  }
}
