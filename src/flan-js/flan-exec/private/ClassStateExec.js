import { FabricUserClass } from '@this/data-model';
import { FlanInternalError, FlanRuntimeError } from '@this/error';

import { ClassExec } from '#p/ClassExec';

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
 */
export class ClassStateExec {
  /** @type {ExpressionExec} The target, which evaluates to the class. */
  #target;

  /** @type {string} The member's name. */
  #member;

  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {ExpressionExec} target The target, which evaluates to the class.
   * @param {string} member The member's name.
   * @param {?FlanSpan} span The span, or `null` for none.
   */
  constructor(target, member, span) {
    this.#target = target;
    this.#member = member;
    this.#span   = span;
    Object.freeze(this);
  }

  //
  // Instance members
  //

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
   * @throws {FlanRuntimeError} Thrown if the static variable's initializer
   *   has not yet run.
   */
  evaluateElseNull(env) {
    const cls = this.#target.evaluateElseNull(env);

    if (!(cls instanceof FabricUserClass)) {
      throw FlanInternalError.unexpectedState('class reference not a class');
    }

    // A static variable's slot, else a static helper function: one name is
    // never both.
    const slot = cls.slotElseNull(this.#member);

    if (slot === null) {
      return ClassStateExec.#found(cls.helperElseNull(this.#member));
    }

    const value = slot.value;

    if (value === null) {
      // A static variable whose initializer has not yet run holds `void`
      // until it has; reading it before is an error.
      const pending = ClassExec.pendingErrorOfSlotElseNull(slot);

      if (pending !== null) {
        throw FlanRuntimeError.withSpan(pending, this.#span);
      }
    }

    return value;
  }

  //
  // Static members
  //

  /**
   * Gives a member the translation's resolution guarantees the class has.
   *
   * @template T
   * @param {?T} member The member, or `null` if the class has none.
   * @returns {T} The member.
   */
  static #found(member) {
    if (member === null) {
      throw FlanInternalError.unexpectedState('class member not found');
    }

    return member;
  }

  static {
    Object.freeze(this);
  }
}
