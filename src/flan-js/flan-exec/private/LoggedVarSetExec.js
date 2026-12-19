/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */
/** @typedef {import('#p/LexicalScope').SlotRef} SlotRef */
/** @typedef {import('#p/UndoLog').UndoLog} UndoLog */
/** @typedef {import('#p/VarSetExec').VarSetExec} VarSetExec */

/**
 * Wrapper around {@link VarSetExec} used only when translating REPL entries
 * with an {@link UndoLog}: records the target `Cell` or `GuardedCell` in the
 * session's undo log before delegating to the wrapped `VarSetExec`. Ordinary
 * programs instantiate plain `VarSetExec` directly and pay no cost.
 */
export class LoggedVarSetExec {
  /** @type {VarSetExec} The wrapped assignment executor. */
  #inner;

  /** @type {number} The target slot index in `locals` or `captures`. */
  #slot;

  /** @type {boolean} Whether the target lives in `frame.locals`. */
  #isLocal;

  /**
   * @type {boolean} Whether the target is a `Cell` / `GuardedCell` (may flip
   * from `false` to `true` via {@link #promoteToCell}).
   */
  #isCell;

  /** @type {UndoLog} The session's undo log. */
  #undoLog;

  /**
   * Constructs an instance.
   *
   * @param {VarSetExec} inner The wrapped `VarSetExec`.
   * @param {SlotRef} slotRef The target binding's resolved slot.
   * @param {UndoLog} undoLog The session's undo log.
   */
  constructor(inner, slotRef, undoLog) {
    this.#inner   = inner;
    this.#slot    = slotRef.slot;
    this.#isLocal = (slotRef.kind === 'localValue')
      || (slotRef.kind === 'localCell');
    this.#isCell  = (slotRef.kind === 'localCell')
      || (slotRef.kind === 'captureCell');
    this.#undoLog = undoLog;
  }

  /**
   * Executes the assignment, as {@link #execute} does, as a statement of a
   * block.
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {?BaseFabricValue} Always `null` (`void`).
   */
  evaluateElseNull(frame) {
    this.execute(frame);
    return null;
  }

  /**
   * Records the target cell in the session's undo log (when the target is a
   * cell) and executes the wrapped assignment.
   *
   * @param {ExecFrame} frame The activation frame.
   */
  execute(frame) {
    if (this.#isCell) {
      this.#undoLog.record(this.#isLocal
        ? frame.locals[this.#slot]
        : frame.captures[this.#slot]);
    }

    this.#inner.execute(frame);
  }

  /**
   * Promotes both this wrapper and its wrapped `VarSetExec` from an unboxed
   * local slot to a local `Cell`.
   */
  promoteToCell() {
    this.#inner.promoteToCell();
    this.#isCell = true;
  }

  static {
    Object.freeze(this);
  }
}
