/** @typedef {import('./CorpusItem.js').CorpusItem} CorpusItem */

/**
 * One corpus item's inputs: what each build reads for it, which is the item
 * itself unless the diff tool converts it (`--via`) or rewrites it (`--map`).
 */
export class ItemInputs {
  /** @type {CorpusItem} The item. */
  #item;

  /** @type {CorpusItem} What the baseline reads. */
  #baseline;

  /** @type {CorpusItem} What the tree reads. */
  #tree;

  /**
   * Constructs an instance.
   *
   * @param {CorpusItem} item The item.
   * @param {CorpusItem} baseline What the baseline reads.
   * @param {CorpusItem} tree What the tree reads.
   */
  constructor(item, baseline, tree) {
    this.#item     = item;
    this.#baseline = baseline;
    this.#tree     = tree;
    Object.freeze(this);
  }

  /** @returns {CorpusItem} What the baseline reads. */
  get baseline() {
    return this.#baseline;
  }

  /** @returns {CorpusItem} The item. */
  get item() {
    return this.#item;
  }

  /** @returns {CorpusItem} What the tree reads. */
  get tree() {
    return this.#tree;
  }

  static {
    Object.freeze(this);
  }
}
