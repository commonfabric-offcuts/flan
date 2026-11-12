/**
 * One figure the in-process bench (`run.js`) reports: a case's name, the
 * number it reports, and that number's unit. Runtime-neutral: this parses
 * the runner's lines of output, so that a tool running the bench (such as
 * `run-ab.js`) can collect them.
 */
export class BenchFigure {
  /** @type {string} The case's name, as the runner reports it. */
  #name;

  /** @type {number} The figure. */
  #value;

  /** @type {string} The unit, such as `MB/s` or `ns/call`. */
  #unit;

  /**
   * Constructs an instance.
   *
   * @param {string} name The case's name.
   * @param {number} value The figure, a finite number.
   * @param {string} unit The unit.
   */
  constructor(name, value, unit) {
    if ((typeof name !== 'string') || (name === '')) {
      throw new Error('`name` must be a non-empty string.');
    } else if (!Number.isFinite(value)) {
      throw new Error('`value` must be a finite number.');
    } else if ((typeof unit !== 'string') || (unit === '')) {
      throw new Error('`unit` must be a non-empty string.');
    }

    this.#name  = name;
    this.#value = value;
    this.#unit  = unit;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The case's name. */
  get name() {
    return this.#name;
  }

  /** @returns {string} The unit. */
  get unit() {
    return this.#unit;
  }

  /** @returns {number} The figure. */
  get value() {
    return this.#value;
  }

  //
  // Static members
  //

  /**
   * @type {string} The pattern of a number as the runner writes one
   * (`toPrecision(3)`, which may use an exponent), as a capturing group.
   */
  static #NUMBER = '([-+]?[0-9.]+(?:e[-+]?[0-9]+)?)';

  /**
   * @type {RegExp} A writing or reading case's line: the name, then
   * megabytes per second, values per second, and milliseconds per document.
   */
  static #DOCUMENT_REGEX = new RegExp(
    `^(\\S+)\\s+${BenchFigure.#NUMBER}\\s+${BenchFigure.#NUMBER}`
    + `\\s+${BenchFigure.#NUMBER}\\s*$`);

  /**
   * @type {RegExp} A call or memory case's line: the name, then the figure
   * and its unit, and perhaps more after.
   */
  static #UNIT_REGEX = new RegExp(`^(\\S+)\\s+${BenchFigure.#NUMBER}\\s+`
    + '(ns/call|B/char|B/value|B/element)\\b');

  /**
   * Parses one line of the runner's output. A writing or reading case's
   * line gives its megabytes per second (`MB/s`); a call case's, its
   * nanoseconds per call (`ns/call`); a memory case's, its bytes per
   * character (`B/char`), per value (`B/value`), or per element of an array
   * (`B/element`). Any other line (the heading, a skipped case, one that
   * could not be written) gives nothing.
   *
   * @param {string} line The line.
   * @returns {?BenchFigure} The figure, or `null` if the line has none.
   */
  static parse(line) {
    const unitMatch = line.match(BenchFigure.#UNIT_REGEX);

    if (unitMatch !== null) {
      return new BenchFigure(unitMatch[1], Number(unitMatch[2]), unitMatch[3]);
    }

    const documentMatch = line.match(BenchFigure.#DOCUMENT_REGEX);

    return (documentMatch === null)
      ? null
      : new BenchFigure(documentMatch[1], Number(documentMatch[2]), 'MB/s');
  }

  static {
    Object.freeze(this);
  }
}
