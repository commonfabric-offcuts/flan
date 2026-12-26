import { FabricUserClass } from '@this/data-model';
import { FlanInternalError, FlanRuntimeError } from '@this/error';

import { Cell } from '#p/Cell';
import { GuardedCell } from '#p/GuardedCell';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricUserObject} FabricUserObject */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */
/** @typedef {import('#p/LexicalScope').SlotRef} SlotRef */
/**
 * @typedef {'static'|'instance'|'nested'} StandsIn Where a `StaticRef`
 * stands (see `ClassRefs.staticRefsOf()`): in the static code of the class
 * it refers to, in that class's objects' code, or in the code of a class
 * inside it.
 */

/**
 * The executable form of a `StaticRef`: a class's reference to private
 * static state, which gives the static variable's value or the static
 * helper function of its name, from the part of a class (see
 * `FabricUserClass`) which is the referenced class's: the class's target
 * evaluates to (lexically, the class whose code it is in), as that part is
 * of the class the code runs for.
 *
 * * In the referenced class's own static code, that is the class `this` is
 *   there: the class itself, or a class under it whose part of it the code
 *   was run for. The read is direct, as a bare name there is; definite
 *   assignment (see `ClassChecks`) covers it.
 * * In the referenced class's objects' code, it is the class of the object
 *   `this` is there (the class itself, or one under it). The read is
 *   **guarded**: it goes through that class's current static table, which
 *   refuses it, with the error which ends the run, until the class is ready.
 * * In the code of a class inside the referenced one, it is the referenced
 *   class itself, guarded likewise.
 */
export class ClassStateExec {
  /** @type {ExpressionExec} The target, which evaluates to the class. */
  #target;

  /** @type {string} The member's name. */
  #memberName;

  /** @type {StandsIn} Where the reference stands (see the class's doc). */
  #standsIn;

  /**
   * @type {boolean} Whether `this` is in `frame.locals` (rather than
   * `frame.captures`), used when {@link #standsIn} is not `'nested'`.
   */
  #thisFromLocal;

  /**
   * @type {number} The slot index of `this`, or `-1` when {@link #standsIn}
   * is `'nested'`.
   */
  #thisSlot;

  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {ExpressionExec} target The target, which evaluates to the class.
   * @param {string} memberName The member's name.
   * @param {StandsIn} standsIn Where the reference stands (see the class's
   *   doc).
   * @param {?SlotRef} thisRef Resolved slot of `this`, or `null` when
   *   `standsIn === 'nested'`.
   * @param {?FlanSpan} span The span, or `null` for none.
   */
  constructor(target, memberName, standsIn, thisRef, span) {
    this.#target        = target;
    this.#memberName    = memberName;
    this.#standsIn      = standsIn;
    this.#thisFromLocal = (thisRef !== null) && (thisRef.kind === 'localValue');
    this.#thisSlot      = (thisRef === null) ? -1 : thisRef.slot;
    this.#span          = span;
    Object.freeze(this);
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates this: the static variable's value (or `null` for `void`, which
   * an optional one may hold), or the static helper function.
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {?BaseFabricValue} The value, or `null` for `void`.
   * @throws {Error} Thrown if the reference is guarded and the class is not
   *   ready, or the variable is not assigned (errors which end the run).
   */
  evaluateElseNull(frame) {
    try {
      const level = this.#target.evaluateElseNull(frame);

      if (!(level instanceof FabricUserClass)) {
        throw FlanInternalError.unexpectedState('class reference not a class');
      }

      /** @type {*} */
      let found;

      switch (this.#standsIn) {
        case 'static': {
          const receiver = this.#thisFromLocal
            ? frame.locals[this.#thisSlot]
            : frame.captures[this.#thisSlot];

          found = /** @type {FabricUserClass} */ (receiver)
            .partStateElseNull(level, this.#memberName);
          break;
        }

        case 'instance': {
          const obj = /** @type {FabricUserObject} */ (this.#thisFromLocal
            ? frame.locals[this.#thisSlot]
            : frame.captures[this.#thisSlot]);

          found = obj.userClass.guardedStateElseNull(level, this.#memberName);
          break;
        }

        default: {
          found = level.guardedStateElseNull(level, this.#memberName);
          break;
        }
      }

      if (found === null) {
        throw FlanInternalError.unexpectedState('class member not found');
      }

      // A slot holds the static variable's value; anything else is the
      // static helper function (or static member class) itself.
      if ((found instanceof Cell) || (found instanceof GuardedCell)) {
        const unassigned = found.unassigned;

        if (unassigned !== null) {
          throw unassigned.errorOf(this.#memberName, this.#span);
        }

        return found.value;
      }

      return /** @type {BaseFabricValue} */ (found);
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }
  }

  static {
    Object.freeze(this);
  }
}
