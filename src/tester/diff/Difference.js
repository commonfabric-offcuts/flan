/** @typedef {import('./CorpusItem.js').CorpusItem} CorpusItem */
/** @typedef {import('./Mode.js').Mode} Mode */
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

  /** @type {Mode} The mode. */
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
   * @param {Mode} parts.mode The mode.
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

  /** @returns {Mode} The mode. */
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

  static {
    Object.freeze(this);
  }
}
