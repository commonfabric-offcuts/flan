import { FabricUserClass } from '@this/data-model';
import { FlanInternalError } from '@this/error';

import { Variable } from '#x/Variable';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/** @typedef {import('#x/Environment').Environment} Environment */

/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */

/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */

/**
 * The executable form of a `StaticRef`: a class's reference to its own
 * private static state, which gives the static variable's value or the
 * static helper function of its name, of the class its target evaluates to.
 * The parser makes one only where the class has that member, and
 * `ClassChecks` checks one given as data likewise, so that what the target
 * evaluates to is the class, and the member is one it has, by the time the
 * reference is evaluated.
 *
 * A reference outside the class's own static code (in its objects' code,
 * or a class's inside it) is **guarded**: it reads through the class's
 * current static table, which refuses it, with the error which ends the
 * run, until the class is ready (see `FabricUserClass`). One in the class's
 * own static code reads directly, as a bare name there does; definite
 * assignment (see `ClassChecks`) covers it.
 */
export class ClassStateExec {
  /** @type {ExpressionExec} The target, which evaluates to the class. */
  #target;

  /** @type {string} The member's name. */
  #member;

  /**
   * @type {boolean} Whether the reference is guarded: outside the class's
   * own static code (see the class's doc).
   */
  #guarded;

  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {ExpressionExec} target The target, which evaluates to the class.
   * @param {string} member The member's name.
   * @param {boolean} guarded Whether the reference is outside the class's
   *   own static code (see the class's doc).
   * @param {?FlanSpan} span The span, or `null` for none.
   */
  constructor(target, member, guarded, span) {
    this.#target  = target;
    this.#member  = member;
    this.#guarded = guarded;
    this.#span    = span;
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
   * @param {Environment} env The environment.
   * @returns {?BaseFabricValue} The value, or `null` for `void`.
   * @throws {Error} Thrown if the reference is guarded and the class is not
   *   ready (the error which ends the run).
   */
  evaluateElseNull(env) {
    const cls = this.#target.evaluateElseNull(env);

    if (!(cls instanceof FabricUserClass)) {
      throw FlanInternalError.unexpectedState('class reference not a class');
    }

    // A static variable's slot, else a static helper function: one name is
    // never both.
    const found = this.#guarded
      ? cls.guardedStateElseNull(this.#member)
      : (cls.slotElseNull(this.#member) ?? cls.helperElseNull(this.#member));

    if (found === null) {
      throw FlanInternalError.unexpectedState('class member not found');
    }

    // A slot holds the static variable's value; anything else is the
    // static helper function (or static member class) itself.
    return (found instanceof Variable)
      ? found.value
      : /** @type {BaseFabricValue} */ (found);
  }

  static {
    Object.freeze(this);
  }
}
