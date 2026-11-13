import { SampleSummary } from './SampleSummary.js';

/**
 * A comparison of two sides' figures, case by case, each case measured
 * several times on each side: the two trees of an A/B bench run
 * (`run-ab.js`), or `labs` and fabrival (`compare-labs.js`). It collects
 * the measurements, summarizes each side's as a median with its spread, and
 * formats a table of them. Runtime-neutral.
 *
 * The table gives, per case, the unit, each side's median and spread, the
 * ratio of the second side's median to the first's, and a verdict: `better`
 * or `worse` when the two spreads do not overlap (so that every measurement
 * of one side beat every one of the other), and `~` when they do; none with
 * fewer than {@link FigureComparison.MIN_TO_JUDGE} measurements a side,
 * since a few measurements of the same thing fall apart by chance often
 * enough (two each, one time in three). Which way
 * is better follows from the unit (see
 * {@link FigureComparison.higherIsBetter});
 * a unit of unknown direction gets no verdict. An instance is a stateful
 * accumulator, so it is not frozen.
 */
export class FigureComparison {
  /** @type {string} The first side's label. */
  #first;

  /** @type {string} The second side's label. */
  #second;

  /**
   * @type {Map<string, { unit: string, first: Array<number>,
   *   second: Array<number> }>} Each case's unit and each side's
   *   measurements, in the order the cases were first added.
   */
  #cases = new Map();

  /**
   * Constructs an instance.
   *
   * @param {string} first The first side's label (the baseline, which the
   *   ratio divides by).
   * @param {string} second The second side's label.
   */
  constructor(first, second) {
    if (first === second) {
      throw new Error('The two labels must differ.');
    }

    this.#first  = first;
    this.#second = second;
  }

  //
  // Instance members
  //

  /**
   * Adds one measurement.
   *
   * @param {string} side The side's label.
   * @param {string} name The case's name.
   * @param {string} unit The unit, the same for every measurement of a case.
   * @param {number} value The measurement.
   */
  add(side, name, unit, value) {
    if ((side !== this.#first) && (side !== this.#second)) {
      throw new Error(`Unknown side: ${side}`);
    }

    let entry = this.#cases.get(name);

    if (entry === undefined) {
      entry = { unit, first: [], second: [] };
      this.#cases.set(name, entry);
    } else if (entry.unit !== unit) {
      throw new Error(`Case ${name} has two units: ${entry.unit}, ${unit}`);
    }

    ((side === this.#first) ? entry.first : entry.second).push(value);
  }

  /**
   * Summarizes each case, in the order the cases were first added.
   *
   * @returns {Array<{ name: string, unit: string, first: ?SampleSummary,
   *   second: ?SampleSummary, ratio: ?number, verdict: ?string }>} One row
   *   per case: each side's summary (`null` if it has no measurement), the
   *   ratio of the medians (second over first, `null` unless both are
   *   measured), and the verdict (`better`, `worse`, `~`, or `null` when
   *   there is none to give: an unknown unit, or too few measurements).
   */
  rows() {
    const result = [];

    for (const [name, entry] of this.#cases) {
      const { unit, first: firstValues, second: secondValues } = entry;
      const first        = (firstValues.length === 0)
        ? null
        : SampleSummary.of(firstValues);
      const second       = (secondValues.length === 0)
        ? null
        : SampleSummary.of(secondValues);
      const both         = (first !== null) && (second !== null);

      result.push(Object.freeze({
        name,
        unit,
        first,
        second,
        ratio:   both ? (second.median / first.median) : null,
        verdict: both ? FigureComparison.#verdictOf(unit, first, second) : null
      }));
    }

    return result;
  }

  /**
   * Formats the table: a heading line, then one line per case.
   *
   * @returns {Array<string>} The lines.
   */
  format() {
    const rows  = this.rows();
    const width = Math.max(4, ...rows.map((r) => r.name.length));
    const cell  = (s) => (s === null) ? '-' : FigureComparison.#cellOf(s);
    const lines = [
      `${'case'.padEnd(width)}  ${'unit'.padEnd(7)}  `
        + `${this.#first.padStart(24)}  ${this.#second.padStart(24)}  `
        + `${'ratio'.padStart(6)}  verdict`
    ];

    for (const r of rows) {
      const ratio = (r.ratio === null) ? '-' : r.ratio.toFixed(3);

      lines.push(`${r.name.padEnd(width)}  ${r.unit.padEnd(7)}  `
        + `${cell(r.first).padStart(24)}  ${cell(r.second).padStart(24)}  `
        + `${ratio.padStart(6)}  ${r.verdict ?? ''}`.trimEnd());
    }

    return lines;
  }

  //
  // Static members
  //

  /**
   * @type {number} The fewest measurements each side needs for a verdict.
   * With three each, two samples of the same thing fall apart one time in
   * ten.
   */
  static MIN_TO_JUDGE = 3;

  /**
   * @type {Map<string, boolean>} The units whose direction is known, each
   * with whether a higher figure is better.
   */
  static #DIRECTIONS = new Map([
    ['MB/s', true],
    ['B/char', false],
    ['B/value', false],
    ['B/element', false],
    ['ns/call', false],
    ['ns/hash', false],
    ['ms', false]
  ]);

  /**
   * Indicates whether a higher figure in the given unit is better: a speed
   * (`MB/s`) is; a time (`ns/call`, `ns/hash`, `ms`) or an amount of memory
   * (`B/char`, `B/value`, `B/element`) is not.
   *
   * @param {string} unit The unit.
   * @returns {?boolean} Whether a higher figure is better, or `null` if the
   *   unit is not one this class has a direction for.
   */
  static higherIsBetter(unit) {
    return FigureComparison.#DIRECTIONS.get(unit) ?? null;
  }

  /**
   * Formats a summary as a table cell: the median, then the spread.
   *
   * @param {SampleSummary} s The summary.
   * @returns {string} The cell.
   */
  static #cellOf(s) {
    const n = (v) => FigureComparison.#numberText(v);

    return `${n(s.median)} (${n(s.min)}-${n(s.max)})`;
  }

  /**
   * Formats a number with three significant digits, without an exponent
   * below a million.
   *
   * @param {number} v The number.
   * @returns {string} The text.
   */
  static #numberText(v) {
    return ((Math.abs(v) >= 1000) && (Math.abs(v) < 1e6))
      ? String(Math.round(v))
      : v.toPrecision(3);
  }

  /**
   * Gives the verdict on the second side against the first.
   *
   * @param {string} unit The unit.
   * @param {SampleSummary} first The first side's summary.
   * @param {SampleSummary} second The second side's summary.
   * @returns {?string} `better` or `worse` if the spreads do not overlap,
   *   `~` if they do, or `null` if the unit's direction is unknown or either
   *   side has too few measurements.
   */
  static #verdictOf(unit, first, second) {
    const higher = FigureComparison.higherIsBetter(unit);
    const least  = FigureComparison.MIN_TO_JUDGE;

    if ((higher === null) || (first.count < least)
        || (second.count < least)) {
      return null;
    } else if (second.min > first.max) {
      return higher ? 'better' : 'worse';
    } else if (second.max < first.min) {
      return higher ? 'worse' : 'better';
    }

    return '~';
  }

  static {
    Object.freeze(this);
  }
}
