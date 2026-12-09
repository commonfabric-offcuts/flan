import { FlanRuntimeError } from '@this/error';

import { Variable } from '#x/Variable';

/**
 * The variables which stand for the names of a run of definitions not yet
 * evaluated, while a class's superclass expression is (see `FuncsExec`):
 * each holds `void`, and is an error to read until it is settled. A
 * reference which finds `void` asks here (see {@link #errorElseNull}),
 * which costs nothing while none is pending.
 */
export class PendingVariables {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {WeakMap<Variable, string>} The pending variables' names. */
  static #pending = new WeakMap();

  /**
   * @type {number} How many variables are pending (so that a reference which
   * finds `void` need look no further while it is zero, as it is but while
   * a class's superclass expression is evaluated).
   */
  static #count = 0;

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

      PendingVariables.#pending.set(variable, name);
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

    const name =
      PendingVariables.#pending.get(/** @type {Variable} */ (variable));

    return (name === undefined)
      ? null
      : FlanRuntimeError.definitionNotEvaluated(name);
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
