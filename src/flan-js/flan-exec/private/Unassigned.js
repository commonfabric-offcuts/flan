import { FlanRuntimeError } from '@this/error';
import { VarRef } from '@this/flan-ast';

/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */

/**
 * What a slot of a class's variable holds until the variable is assigned: which
 * kind of variable it is, for the message of the error for a read of it. There
 * is one instance per kind, which every such slot shares.
 *
 * The parser's checks keep most code from reading a variable too soon. But code
 * of a member class may use a variable of the class around it which the
 * constructor's body assigns, or any at all in an AST read as data, and static
 * initialization can run that code before that class's construction has
 * assigned them all (see the manual's page on initialization). So an unassigned
 * slot is distinct from one which holds `void`, and a read tells the two apart
 * only once it has found no value.
 */
export class Unassigned {
  /** @type {boolean} Whether the variable is of a class's static side. */
  #isStatic;

  /** @type {boolean} Whether the variable is a member class's name. */
  #isMemberClass;

  /**
   * Constructs an instance. Use {@link #of}, not this.
   *
   * @param {boolean} isStatic Whether the variable is of a class's static side.
   * @param {boolean} isMemberClass Whether it is a member class's name.
   */
  constructor(isStatic, isMemberClass) {
    this.#isStatic      = isStatic;
    this.#isMemberClass = isMemberClass;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Makes the error for a read of the variable, or an assignment of it by what
   * is not to give it its first value, which ends the run.
   *
   * @param {string} name The variable's name.
   * @param {?FlanSpan} span The span of the read or the assignment, or `null`
   *   if it has none.
   * @param {boolean} [isSet] Whether it is an assignment (`false` by default).
   * @returns {*} The error.
   */
  errorOf(name, span, isSet = false) {
    return FlanRuntimeError.withSpan(
      FlanRuntimeError.variableNotAssigned(VarRef.variableTextOf(name),
        this.#isStatic, this.#isMemberClass, isSet),
      span);
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<Unassigned>} The instances (see {@link #of}). */
  static #ALL = Object.freeze([
    new Unassigned(false, false), new Unassigned(false, true),
    new Unassigned(true, false), new Unassigned(true, true)
  ]);

  /**
   * Gets the instance for a kind of variable.
   *
   * @param {boolean} isStatic Whether the variable is of a class's static side.
   * @param {boolean} isMemberClass Whether it is a member class's name.
   * @returns {Unassigned} The instance.
   */
  static of(isStatic, isMemberClass) {
    return Unassigned.#ALL[(isStatic ? 2 : 0) + (isMemberClass ? 1 : 0)];
  }

  static {
    Object.freeze(this);
  }
}
