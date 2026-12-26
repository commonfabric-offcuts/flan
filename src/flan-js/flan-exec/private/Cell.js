import { BaseFabricValue } from '@this/data-model';
import { FlanArgError } from '@this/error';

/** @typedef {import('#p/Unassigned').Unassigned} Unassigned */

/**
 * A mutable cell: the box a captured mutable declaration (`let`) or a class
 * member variable binds its slot to, which holds a value, or `void` if the
 * cell may hold `void`. Because the frame slot holds the cell itself, every
 * closure that captures the slot shares the cell and sees every assignment.
 */
export class Cell {
  /** @type {?BaseFabricValue} The value, or `null` for `void`. */
  #value;

  /**
   * @type {boolean|Unassigned} Whether the cell may hold `void`; or, for the
   * cell of a class's variable, which may, what it is until it is assigned.
   * The latter means nothing while the cell has a value, so assigning one
   * leaves it be, and assigning `void` makes it `true`. (It has no field of its
   * own, which would cost each object made.)
   */
  #opt;

  /**
   * Constructs an instance.
   *
   * @param {?BaseFabricValue} value The initial value, or `null` for `void`,
   *   which only an optional cell may hold.
   * @param {boolean|Unassigned} [opt] Whether the cell may hold `void`
   *   (`false` by default); or, for a class's variable, which may, what it is
   *   until it is assigned.
   */
  constructor(value, opt = false) {
    this.#opt   = opt;
    this.#value = Cell.#checkValue(value, opt);
  }

  //
  // Instance members
  //

  /**
   * @returns {boolean} Whether the cell may hold `void` (whether its variable
   * was declared `let ?<name>`).
   */
  get opt() {
    return this.#opt !== false;
  }

  /**
   * @returns {?Unassigned} What the cell is, if it is a class's variable which
   * has not been assigned; or `null` if not.
   */
  get unassigned() {
    return ((this.#value === null) && (typeof this.#opt === 'object'))
      ? this.#opt
      : null;
  }

  /** @returns {?BaseFabricValue} The value, or `null` for `void`. */
  get value() {
    return this.#value;
  }

  /**
   * Sets the value.
   *
   * @param {?BaseFabricValue} value The value, or `null` for `void`, which
   *   only an optional cell may hold.
   */
  set value(value) {
    this.#value = Cell.#checkValue(value, this.#opt);

    if (value === null) {
      this.#opt = true;
    }
  }

  /**
   * Restores what the cell held during REPL checkpoint rollback.
   *
   * @param {?BaseFabricValue} value The saved value, or `null` for `void`.
   * @param {?Unassigned} unassigned What {@link #unassigned} was.
   */
  restoreValue(value, unassigned) {
    this.#value = value;
    this.#opt   = unassigned ?? this.#opt;
  }

  //
  // Static members
  //

  /**
   * Checks a value for a cell: a value, or `null` for `void` if the cell may
   * hold it.
   *
   * @param {?BaseFabricValue} value The value, or `null` for `void`.
   * @param {boolean|Unassigned} opt As {@link #opt} is.
   * @returns {?BaseFabricValue} `value`.
   */
  static #checkValue(value, opt) {
    if (value === null) {
      if (opt === false) {
        throw FlanArgError.mustBe('value', 'a value');
      }
    } else {
      BaseFabricValue.mustBeValue(value);
    }

    return value;
  }

  static {
    Object.freeze(this);
  }
}
