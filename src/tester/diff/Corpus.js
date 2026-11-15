/** @typedef {import('./CorpusItem.js').CorpusItem} CorpusItem */

/**
 * The diff tool's corpus: the items of every source, in the order added,
 * deduplicated by content (an item whose format and bytes are those of one
 * already added is dropped), with a count of what each source contributed.
 */
export class Corpus {
  /** @type {Map<string, CorpusItem>} The items, by key. */
  #items = new Map();

  /**
   * @type {Map<string, { added: number, duplicates: number }>} What each
   * source contributed, by the source's name, in the order first seen.
   */
  #origins = new Map();

  // @defaultConstructor

  /** @returns {Array<CorpusItem>} The items, in the order added. */
  get items() {
    return [...this.#items.values()];
  }

  /** @returns {number} How many items there are. */
  get size() {
    return this.#items.size;
  }

  /**
   * Adds an item, unless an item with the same format and bytes is already
   * here.
   *
   * @param {string} origin The name of the source, for the summary:
   *   `conformance`, `generated ints`, and so on.
   * @param {CorpusItem} item The item.
   * @returns {boolean} `true` if it was added, `false` if it was a duplicate.
   */
  add(origin, item) {
    let counts = this.#origins.get(origin);

    if (counts === undefined) {
      counts = { added: 0, duplicates: 0 };
      this.#origins.set(origin, counts);
    }

    if (this.#items.has(item.key)) {
      counts.duplicates++;
      return false;
    }

    this.#items.set(item.key, item);
    counts.added++;
    return true;
  }

  /**
   * Describes what each source contributed, one line per source:
   * `conformance: 2948 items (412 duplicates dropped)`, say.
   *
   * @returns {Array<string>} The lines.
   */
  summaryLines() {
    const result = [];

    for (const [origin, { added, duplicates }] of this.#origins) {
      const dropped = (duplicates === 0)
        ? ''
        : ` (${duplicates} duplicate${(duplicates === 1) ? '' : 's'} dropped)`;
      result.push(`${origin}: ${added} item${(added === 1) ? '' : 's'}${dropped}`);
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
