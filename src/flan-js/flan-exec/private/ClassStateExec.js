import { FabricUserClass } from '@this/data-model';
import { FlanInternalError, FlanRuntimeError } from '@this/error';

import { ClassExec } from '#p/ClassExec';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/** @typedef {import('#x/Environment').Environment} Environment */

/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */

/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */

/**
 * The executable form of a class's reference to itself which reaches its
 * private state (see `@this/flan-ast`'s `ClassRefs`): a getter call on
 * `class` or on the class's name, in the class's own code, for which the
 * class object has no method, which gives the static variable's value or the
 * static helper function of that name instead. (A method call likewise is a
 * call of what this gives.) The resolution, from the class's body, is the
 * translation's, so that what the target evaluates to is the class, and
 * the member is one it has, by the time the reference is evaluated.
 */
export class ClassStateExec {
  /** @type {ExpressionExec} The target, which evaluates to the class. */
  #target;

  /** @type {string} The member's name. */
  #member;

  /**
   * @type {boolean} Whether the member is a static variable (rather than a
   * static helper function).
   */
  #isVariable;

  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {ExpressionExec} target The target, which evaluates to the class.
   * @param {string} member The member's name.
   * @param {boolean} isVariable Whether the member is a static variable
   *   (rather than a static helper function).
   * @param {?FlanSpan} span The span, or `null` for none.
   */
  constructor(target, member, isVariable, span) {
    this.#target     = target;
    this.#member     = member;
    this.#isVariable = isVariable;
    this.#span       = span;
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

    if (!this.#isVariable) {
      return ClassStateExec.#found(cls.helperElseNull(this.#member));
    }

    const slot  = ClassStateExec.#found(cls.slotElseNull(this.#member));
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
