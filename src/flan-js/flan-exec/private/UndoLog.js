import { GuardedCell } from '#p/GuardedCell';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Cell').Cell} Cell */

/**
 * Per-session undo log for interactive REPL checkpointing: while an entry is
 * active ({@link #begin}), records the pre-entry value of each {@link Cell} or
 * {@link GuardedCell} before its first mutation in that entry, so a vat-ending
 * crash (limit error, stack overflow) or `Ctrl-C` interrupt can roll back
 * every mutated cell in reverse order ({@link #rollback}) while an ordinary
 * completion or ordinary Flan error simply discards the log ({@link #commit}).
 *
 * Each cell is logged at most once per entry, so a long loop of assignments
 * keeps the log bounded by the number of distinct cells touched. A one-cell
 * inline cache (`#lastCell`) avoids even a `Set` lookup on repeated writes to
 * the same cell.
 */
export class UndoLog {
  /** @type {boolean} Whether an entry is currently being logged. */
  #active = false;

  /**
   * @type {?(Cell|GuardedCell)} Most recently recorded cell in the current
   * entry (fast path for repeated writes to one cell in a loop).
   */
  #lastCell = null;

  /** @type {Set<Cell|GuardedCell>} Cells already recorded in this entry. */
  #seen = new Set();

  /**
   * @type {Array<{ cell: Cell|GuardedCell, value: ?BaseFabricValue }>} Saved
   * pre-entry values in order of first mutation.
   */
  #entries = [];

  /**
   * @type {number} Entry count from the most recent completed or rolled-back
   * run.
   */
  #lastSize = 0;

  // @defaultConstructor

  /**
   * @returns {number} Number of distinct cells logged by the most recent
   * entry (or the current entry while active).
   */
  get lastSize() {
    return this.#active ? this.#entries.length : this.#lastSize;
  }

  /**
   * Starts logging for a new entry.
   */
  begin() {
    this.#seen.clear();
    this.#entries.length = 0;
    this.#lastCell       = null;
    this.#active         = true;
  }

  /**
   * Finishes the current entry without rolling back (used on normal completion
   * or an ordinary Flan error that unwound cleanly).
   */
  commit() {
    this.#lastSize       = this.#entries.length;
    this.#active         = false;
    this.#lastCell       = null;
    this.#seen.clear();
    this.#entries.length = 0;
  }

  /**
   * Records `cell`'s current value if this is its first write in the active
   * entry. A class's variable which is unassigned has none to go back to: what
   * may assign it is only the constructor, so its object (or class) is made by
   * this entry, and no earlier one has seen it.
   *
   * @param {Cell|GuardedCell} cell The cell about to be assigned.
   */
  record(cell) {
    if (!this.#active || (cell === this.#lastCell)) {
      return;
    }

    this.#lastCell = cell;

    if (!this.#seen.has(cell)) {
      this.#seen.add(cell);

      if (cell.unassigned === null) {
        this.#entries.push({ cell, value: cell.value });
      }
    }
  }

  /**
   * Restores every recorded cell to its pre-entry value in reverse order
   * (newest first) and clears the log.
   */
  rollback() {
    this.#lastSize = this.#entries.length;
    this.#active   = false;
    this.#lastCell = null;

    for (let i = this.#entries.length - 1; i >= 0; i--) {
      const { cell, value } = this.#entries[i];

      if (cell instanceof GuardedCell) {
        cell.restoreValue(value);
      } else {
        cell.value = value;
      }
    }

    this.#seen.clear();
    this.#entries.length = 0;
  }

  static {
    Object.freeze(this);
  }
}
