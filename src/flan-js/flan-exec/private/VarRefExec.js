import { FlanInternalError, FlanRuntimeError } from '@this/error';
import { VarRef } from '@this/flan-ast';

import { Cell } from '#p/Cell';
import { Environment } from '#p/Environment';
import { PendingCells } from '#p/PendingCells';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/flan-ast').Id} Id */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */
/** @typedef {import('#p/LexicalScope').SlotKind} SlotKind */
/** @typedef {import('#p/LexicalScope').SlotRef} SlotRef */

/**
 * The executable form of a `VarRef`: what evaluating a variable reference
 * does, which is to read its statically resolved slot in the activation frame
 * (local value, local cell, captured value, captured cell, or external host
 * binding) and produce the value it holds, or `null` for `void`. One of the
 * internal objects that `Translator` makes from a parsed expression.
 */
export class VarRefExec {
  /** @type {Id} The id (used for unbound errors and breaker arg use). */
  #id;

  /** @type {SlotKind} Where and how the binding is stored. */
  #kind;

  /** @type {number} The slot index in `locals` or `captures`. */
  #slot;

  /**
   * @type {boolean} Whether a `null` read from a cell may be a pending
   * definition of a `FuncsExec` run containing a class.
   */
  #mayBePending;

  /** @type {?FlanSpan} The node's span, or `null` if it has none. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {VarRef} variable The variable reference.
   * @param {SlotRef} slotRef Its statically resolved slot.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   */
  constructor(variable, slotRef, span) {
    this.#id           = variable.id;
    this.#kind         = slotRef.kind;
    this.#slot         = slotRef.slot;
    this.#mayBePending = slotRef.mayBePending;
    this.#span         = span;
    Object.freeze(this);
  }

  /** @returns {Id} The id of the variable referred to. */
  get id() {
    return this.#id;
  }

  /**
   * @returns {?FlanSpan} The span an error about this reference carries, or
   * `null` if it has none.
   */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates the reference: the value its slot holds, or `null` if it is
   * bound to `void` (as an omitted optional argument is).
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {?BaseFabricValue} The value, or `null` for `void`.
   * @throws {FlanRuntimeError} Thrown if an external name is not bound, or a
   *   class-run definition is read before it is evaluated, or a class's
   *   variable before it is assigned.
   */
  evaluateElseNull(frame) {
    switch (this.#kind) {
      case 'localValue': {
        return frame.locals[this.#slot];
      }

      case 'captureValue': {
        return frame.captures[this.#slot];
      }

      case 'localCell': {
        return this.#readCell(frame.locals[this.#slot]);
      }

      case 'captureCell': {
        return this.#readCell(frame.captures[this.#slot]);
      }

      default: {
        return this.#readExternal(frame.captures[this.#slot]);
      }
    }
  }

  /**
   * Promotes this reference from an unboxed local value to a {@link Cell},
   * called by `LexicalScope` during translation when a nested closure
   * captures the binding.
   */
  promoteToCell() {
    if (this.#kind !== 'localValue') {
      throw FlanInternalError.unexpectedState(
        `cannot promote \`VarRefExec\` of kind \`${this.#kind}\` to a cell`);
    }

    this.#kind = 'localCell';
  }

  /**
   * Reads a value from a {@link Cell} (or `GuardedCell`).
   *
   * @param {Cell} cell The cell.
   * @returns {?BaseFabricValue} The value, or `null` for `void`.
   */
  #readCell(cell) {
    const value = cell.value;

    if (value === null) {
      this.#checkVoid(cell);
    }

    return value;
  }

  /**
   * Checks that a cell which has no value holds `void`, and is not a class's
   * variable which has not been assigned, or a pending definition.
   *
   * @param {Cell} cell The cell.
   */
  #checkVoid(cell) {
    const unassigned = cell.unassigned;

    if (unassigned !== null) {
      throw unassigned.errorOf(/** @type {string} */ (this.#id), this.#span);
    }

    const pending = this.#mayBePending
      ? PendingCells.errorElseNull(cell)
      : null;

    if (pending !== null) {
      throw FlanRuntimeError.withSpan(pending, this.#span);
    }
  }

  /**
   * Reads a value from a raw binding extracted from a host `Environment`.
   *
   * @param {*} bound The raw binding.
   * @returns {?BaseFabricValue} The value, or `null` for `void`.
   */
  #readExternal(bound) {
    if (bound === Environment.UNBOUND) {
      throw FlanRuntimeError.withSpan(
        FlanRuntimeError.unboundVariable(VarRef.variableTextOf(this.#id)),
        this.#span);
    }

    if (bound instanceof Cell) {
      const value = bound.value;

      if (value === null) {
        const pending = PendingCells.errorElseNull(bound);

        if (pending !== null) {
          throw FlanRuntimeError.withSpan(pending, this.#span);
        }
      }

      return value;
    }

    return /** @type {?BaseFabricValue} */ (bound);
  }

  static {
    Object.freeze(this);
  }
}
