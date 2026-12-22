import { Buffer } from 'node:buffer';

/**
 * The entries which an interactive session keeps for `Up` and `Down` to go
 * through: each entry given to {@link #add}, but for a blank one, one the same
 * as the entry kept before it, and one too long by itself. There are at most
 * {@link EntryHistory.MAX_COUNT} of them, of at most
 * {@link EntryHistory.MAX_BYTES} in all, and the oldest go first.
 */
export class EntryHistory {
  /** @type {Array<string>} The entries, the latest first. */
  #entries = [];

  // @defaultConstructor

  //
  // Instance members
  //

  /** @returns {ReadonlyArray<string>} The entries kept, the latest first. */
  get entries() {
    return Object.freeze([...this.#entries]);
  }

  /**
   * Adds an entry, if it is one to keep, and drops the oldest ones past the
   * bounds.
   *
   * @param {string} entry The entry's text.
   */
  add(entry) {
    const entries = this.#entries;

    if ((entry.trim() === '') || (entry === entries[0])
        || (Buffer.byteLength(entry) > EntryHistory.MAX_BYTES)) {
      return;
    }

    entries.unshift(entry);

    let bytes = entries.reduce((sum, e) => sum + Buffer.byteLength(e), 0);

    while ((entries.length > EntryHistory.MAX_COUNT)
        || (bytes > EntryHistory.MAX_BYTES)) {
      bytes -= Buffer.byteLength(/** @type {string} */ (entries.pop()));
    }
  }

  //
  // Static members
  //

  /** @type {number} The most entries kept. */
  static MAX_COUNT = 1000;

  /** @type {number} The most bytes kept, of the entries' text in UTF-8. */
  static MAX_BYTES = 1024 * 1024;

  static {
    Object.freeze(this);
  }
}
