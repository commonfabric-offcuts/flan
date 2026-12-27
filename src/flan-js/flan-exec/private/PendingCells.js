import { FlanRuntimeError } from '@this/error';
import { VarRef } from '@this/flan-ast';

import { Cell } from '#p/Cell';

/**
 * The cells which stand for the names of a run of definitions not yet
 * evaluated, while a class's superclass expression is (see `FuncsExec`):
 * each holds `void`, and is an error to read until it is settled. A reference
 * which finds `void` checks for one of these (see {@link #errorElseNull}),
 * which costs nothing while none is pending.
 */
export class PendingCells {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {WeakMap<Cell, string>} The pending cells' names. */
  static #pending = new WeakMap();

  /**
   * @type {Array<Cell>} Cells marked pending since the stack last cleared, so
   * a REPL checkpoint rollback after a `Ctrl-C` interrupt (which skips
   * `finally`) can settle any cells left pending.
   */
  static #active = [];

  /**
   * @type {number} How many cells are pending (so that a reference which finds
   * `void` need look no further while it is zero, as it is but while a class's
   * superclass expression is evaluated).
   */
  static #count = 0;

  /**
   * Makes the cells which stand for the names of a run of definitions not yet
   * evaluated, while a class's superclass expression is evaluated: each holds
   * `void`, and reading it is an error until {@link #settle}.
   *
   * @param {ReadonlyArray<string>} names The names.
   * @returns {Array<Cell>} The cells, one per name.
   */
  static definitions(names) {
    return names.map((name) => {
      const cell = new Cell(null, true);

      PendingCells.#pending.set(cell, name);
      PendingCells.#active.push(cell);
      PendingCells.#count++;

      return cell;
    });
  }

  /**
   * Gets the error for a read of a cell which found `void`, if it is pending.
   * Called only once a reference has found `void`.
   *
   * @param {?object} cell The cell, or `null` for none.
   * @returns {?FlanRuntimeError} The error, or `null` if it is not pending.
   */
  static errorElseNull(cell) {
    if ((PendingCells.#count === 0) || (cell === null)) {
      return null;
    }

    const name = PendingCells.#pending.get(/** @type {Cell} */ (cell));

    return (name === undefined)
      ? null
      : FlanRuntimeError.definitionNotEvaluated(VarRef.referenceTextOf(name));
  }

  /**
   * Captures the current pending-cell watermark so {@link #settleSince} can
   * settle any cells left pending if an interrupt skips `finally`.
   *
   * @returns {number} The watermark.
   */
  static mark() {
    return PendingCells.#active.length;
  }

  /**
   * Ends a cell's pendency, if it is pending.
   *
   * @param {Cell} cell The cell.
   */
  static settle(cell) {
    if (PendingCells.#pending.delete(cell)) {
      PendingCells.#count--;

      if (PendingCells.#count === 0) {
        PendingCells.#active.length = 0;
      }
    }
  }

  /**
   * Settles every cell marked pending at or after `watermark` (used when
   * rolling back after a `Ctrl-C` interrupt skips `FuncsExec`'s `finally`).
   *
   * @param {number} watermark The value returned by {@link #mark}.
   */
  static settleSince(watermark) {
    for (let i = PendingCells.#active.length - 1; i >= watermark; i--) {
      PendingCells.settle(PendingCells.#active[i]);
    }

    if (PendingCells.#active.length > watermark) {
      PendingCells.#active.length = watermark;
    }
  }

  static {
    Object.freeze(this);
  }
}
