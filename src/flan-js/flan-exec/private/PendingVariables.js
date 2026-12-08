import { FlanRuntimeError } from '@this/error';

import { Variable } from '#x/Variable';

/**
 * @typedef {{ className: ?string, name: string }} Pending
 * What a variable is pending as: a static variable not yet assigned (its
 * class's name and its own), or a definition of a run not yet evaluated (its
 * name, and no class's).
 */

/**
 * The variables which hold `void` until something happens, and which are an
 * error to read until then: a class's static variables' slots, until each
 * is assigned (see `ClassExec`); and the names of a run of definitions not
 * yet evaluated, while a class's superclass expression is (see
 * `FuncsExec`). A reference which finds `void` asks here (see
 * {@link #errorElseNull}), which costs nothing while none is pending.
 */
export class PendingVariables {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {WeakMap<Variable, Pending>} The pending variables. */
  static #pending = new WeakMap();

  /**
   * @type {number} How many variables are pending (so that a reference which
   * finds `void` need look no further while it is zero, as it is but while
   * classes are being defined, or after a static constructor has failed,
   * whose unassigned variables stay pending).
   */
  static #count = 0;

  /**
   * Adds to the count of pending variables, for those {@link #mark} has
   * marked, once they may be read (once their class's static constructor
   * is to run).
   *
   * @param {number} count How many to add.
   */
  static addCount(count) {
    PendingVariables.#count += count;
  }

  /**
   * Makes the variables which stand for the names of a run of definitions
   * not yet evaluated, while a class's superclass expression is evaluated:
   * each holds `void`, and reading it is an error until {@link #settle}.
   *
   * @param {ReadonlyArray<string>} names The names.
   * @returns {Array<Variable>} The variables, one per name.
   */
  static definitions(names) {
    return names.map((name) => {
      const variable = new Variable(null, true);

      PendingVariables.#pending.set(variable, { className: null, name });
      PendingVariables.#count++;

      return variable;
    });
  }

  /**
   * Gets the error for a read of a variable which found `void`, if it is
   * pending. Called only once a reference has found `void`.
   *
   * @param {?object} variable The variable, or `null` for none.
   * @returns {?FlanRuntimeError} The error, or `null` if it is not pending.
   */
  static errorElseNull(variable) {
    if ((PendingVariables.#count === 0) || (variable === null)) {
      return null;
    }

    const pending =
      PendingVariables.#pending.get(/** @type {Variable} */ (variable));

    if (pending === undefined) {
      return null;
    }

    return (pending.className === null)
      ? FlanRuntimeError.definitionNotEvaluated(pending.name)
      : FlanRuntimeError.staticVariableNotInitialized(pending.className,
        pending.name);
  }

  /**
   * Tells whether a variable is pending.
   *
   * @param {Variable} variable The variable.
   * @returns {boolean} Whether it is.
   */
  static has(variable) {
    return PendingVariables.#pending.has(variable);
  }

  /**
   * Marks a static variable's slot pending, until it is settled. It counts
   * once {@link #addCount} counts it.
   *
   * @param {Variable} variable The slot.
   * @param {string} className Its class's name.
   * @param {string} name Its name.
   */
  static mark(variable, className, name) {
    PendingVariables.#pending.set(variable, { className, name });
  }

  /**
   * Ends a variable's pendency, if it is pending.
   *
   * @param {Variable} variable The variable.
   */
  static settle(variable) {
    if (PendingVariables.#pending.delete(variable)) {
      PendingVariables.#count--;
    }
  }

  static {
    Object.freeze(this);
  }
}
