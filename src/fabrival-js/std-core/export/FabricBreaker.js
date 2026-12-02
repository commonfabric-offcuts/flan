import { FabricClass, FabricObject } from '@this/data-model';
import { FabrivalRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */

/**
 * What a call of a breaker's `break` throws to end the evaluation of the
 * block which made the breaker: not an error, and caught only there (see
 * {@link FabricBreaker#breakOf}). It is a plain object rather than an
 * `Error`, since it never needs a stack.
 */
class BreakSignal {
  /** @type {FabricBreaker} The breaker whose `break` was called. */
  breaker;

  /** @type {?BaseFabricValue} The value to produce, or `null` for none. */
  value;

  /**
   * Constructs an instance.
   *
   * @param {FabricBreaker} breaker The breaker whose `break` was called.
   * @param {?BaseFabricValue} value The value to produce, or `null` for none.
   */
  constructor(breaker, value) {
    this.breaker = breaker;
    this.value   = value;
    Object.freeze(this);
  }

  static {
    Object.freeze(this);
  }
}

/**
 * A breaker, per the manual's runtime chapter: an `object` of class
 * `Breaker`, which a block with a breaker (`block <name> { ... }`, and the
 * blocks `while` and functions are made of) makes for its evaluation. Its
 * one method, `break`, ends that evaluation at once, the block producing
 * the value it is given, or no value if it is given none. Once the block
 * which made it has finished, a call of `break` is a runtime error. Each
 * breaker is new, with the next `iota` of its vat.
 */
export class FabricBreaker extends FabricObject {
  /** @type {boolean} Whether the block which made this is unfinished. */
  #active = true;

  /**
   * @type {?string} The name this breaker is bound to (e.g. `break
   * return`), or `null` if unknown; it chooses the wording of the error for
   * an escape after this breaker is finished.
   */
  #bindingName;

  /**
   * Constructs an instance, active until {@link #finish} is called.
   *
   * @param {FabricIota} iota The breaker's `iota`.
   * @param {?string} [bindingName] The name the breaker is bound to, or
   *   `null` (the default) if unknown.
   */
  constructor(iota, bindingName = null) {
    super(iota);
    this.#bindingName = bindingName;
  }

  //
  // Instance members
  //

  /**
   * Gets what an escape by this breaker produces, if the given thrown value
   * is one: so the block which made this breaker catches what its own
   * breaker's `break` throws, and nothing else.
   *
   * @param {*} thrown A value which was thrown.
   * @returns {?{ value: ?BaseFabricValue }} What the escape produces (`value`
   *   is `null` for no value), or `null` if `thrown` is not an escape by this
   *   breaker.
   */
  breakOf(thrown) {
    return ((thrown instanceof BreakSignal) && (thrown.breaker === this))
      ? { value: thrown.value }
      : null;
  }

  /**
   * Marks the block which made this breaker as finished: after this, a
   * call of `break` is an error.
   */
  finish() {
    this.#active = false;
  }

  /**
   * The model method `break`: ends the evaluation of the block which
   * made this breaker, which then produces the given value, or no value. It
   * never returns.
   *
   * @param {?BaseFabricValue} [value] The value to produce, or `null` (the
   *   default, which is also what no argument is) for no value. An optional
   *   argument (see `_prot_optionalArguments()`).
   * @returns {never} Never returns.
   * @throws {FabrivalRuntimeError} Thrown if the block which made this
   *   breaker has finished.
   */
  _model_break(value = null) {
    if (!this.#active) {
      throw FabrivalRuntimeError.breakerFinished(this.#bindingName);
    }

    throw new BreakSignal(this, value);
  }

  //
  // Static members
  //

  /** @type {string} The name of the class. */
  static CLASS_NAME = 'Breaker';

  /** @type {FabricClass} The class, as a value. */
  static CLASS = FabricClass.define('Breaker', -12n);

  static {
    this._prot_optionalArguments('break', 1);
    Object.freeze(this);
  }
}
