/** @typedef {import('./BaseMode.js').BaseMode} BaseMode */
/** @typedef {import('./CorpusItem.js').CorpusItem} CorpusItem */
/** @typedef {import('./RunOutcome.js').RunOutcome} RunOutcome */

/**
 * One difference that no expectation explains: the corpus item, the mode,
 * the input each build read (which differ from the item only under `--via`
 * or `--map`), the
 * arguments each build ran with, each build's outcome, and the class of the
 * difference.
 */
export class Difference {
  /** @type {CorpusItem} The corpus item. */
  #item;

  /** @type {CorpusItem} The input the baseline read. */
  #baselineInput;

  /** @type {CorpusItem} The input the tree read. */
  #treeInput;

  /** @type {BaseMode} The mode. */
  #mode;

  /** @type {ReadonlyArray<string>} The baseline's arguments. */
  #baselineArgs;

  /** @type {ReadonlyArray<string>} The tree's arguments. */
  #treeArgs;

  /** @type {RunOutcome} The baseline's outcome. */
  #baseline;

  /** @type {RunOutcome} The tree's outcome. */
  #tree;

  /** @type {string} The class. */
  #className;

  /**
   * Constructs an instance.
   *
   * @param {object} parts The parts.
   * @param {CorpusItem} parts.item The corpus item.
   * @param {CorpusItem} parts.baselineInput The input the baseline read.
   * @param {CorpusItem} parts.treeInput The input the tree read.
   * @param {BaseMode} parts.mode The mode.
   * @param {ReadonlyArray<string>} parts.baselineArgs The baseline's
   *   arguments.
   * @param {ReadonlyArray<string>} parts.treeArgs The tree's arguments.
   * @param {RunOutcome} parts.baseline The baseline's outcome.
   * @param {RunOutcome} parts.tree The tree's outcome.
   * @param {string} parts.className The class.
   */
  constructor({
    item, baselineInput, treeInput, mode, baselineArgs, treeArgs, baseline,
    tree, className
  }) {
    this.#item          = item;
    this.#baselineInput = baselineInput;
    this.#treeInput     = treeInput;
    this.#mode          = mode;
    this.#baselineArgs  = Object.freeze([...baselineArgs]);
    this.#treeArgs      = Object.freeze([...treeArgs]);
    this.#baseline      = baseline;
    this.#tree          = tree;
    this.#className     = className;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {RunOutcome} The baseline's outcome. */
  get baseline() {
    return this.#baseline;
  }

  /** @returns {ReadonlyArray<string>} The baseline's arguments. */
  get baselineArgs() {
    return this.#baselineArgs;
  }

  /** @returns {CorpusItem} The input the baseline read. */
  get baselineInput() {
    return this.#baselineInput;
  }

  /** @returns {string} The class. */
  get className() {
    return this.#className;
  }

  /** @returns {CorpusItem} The corpus item. */
  get item() {
    return this.#item;
  }

  /**
   * @returns {string} The kind: the class, with the first line in which each
   * output differs, but for the name and the numbers of a location, any other
   * numbers, and what is quoted. Two differences of one kind are likely to have
   * one cause, whatever modes they are in.
   */
  get kind() {
    const parts = [
      this.#className,
      ...Difference.#firstDifferingLines(
        this.#baseline.stderr, this.#tree.stderr),
      ...Difference.#firstDifferingLines(
        this.#baseline.stdout, this.#tree.stdout)
    ];

    return parts.map((p) => p
      .replace(/^(?:\([^)]*\)|[\w.]+)(?=:\d+:\d+)/, '_')
      .replace(/`[^`]*`/g, '`_`')
      .replace(/-?\d+/g, '0')
      .slice(0, 200)).join('\n');
  }

  /** @returns {BaseMode} The mode. */
  get mode() {
    return this.#mode;
  }

  /** @returns {RunOutcome} The tree's outcome. */
  get tree() {
    return this.#tree;
  }

  /** @returns {ReadonlyArray<string>} The tree's arguments. */
  get treeArgs() {
    return this.#treeArgs;
  }

  /** @returns {CorpusItem} The input the tree read. */
  get treeInput() {
    return this.#treeInput;
  }

  //
  // Static members
  //

  /**
   * Gets the first line in which two texts differ.
   *
   * @param {string} a The one text.
   * @param {string} b The other.
   * @returns {Array<string>} The line of each, or nothing if the texts are
   *   the same.
   */
  static #firstDifferingLines(a, b) {
    const aLines = a.split('\n');
    const bLines = b.split('\n');

    for (let i = 0; i < Math.max(aLines.length, bLines.length); i++) {
      if (aLines[i] !== bLines[i]) {
        return [aLines[i] ?? '', bLines[i] ?? ''];
      }
    }

    return [];
  }

  static {
    Object.freeze(this);
  }
}
