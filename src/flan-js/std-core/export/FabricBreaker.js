import {
  FabricClass, FabricInt, FabricObject, IotaFactory
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';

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
 * the value it is given, or `void` if it is given none. Once the block
 * which made it has finished, a call of `break` is a runtime error. Each
 * breaker is new, with the next `iota` of its vat.
 *
 * The **exit breaker** of a vat (the built-in object `exit`, which each vat
 * has its own of, in its intrinsics: `intrinsics.exit`) is made by
 * {@link FabricBreaker.makeExit} instead: the context which runs a program
 * catches its escape at the program's top ({@link #exitStatusOf}), and ends
 * the run with the status it is given, which its `break` checks is an `int`
 * from 0 to 255.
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

  /** @type {boolean} Whether this is a vat's exit breaker. */
  #exit;

  /**
   * Constructs an instance, active until {@link #finish} is called.
   *
   * @param {FabricIota} iota The breaker's `iota`.
   * @param {?string} [bindingName] The name the breaker is bound to, or
   *   `null` (the default) if unknown.
   * @param {boolean} [exit] Whether this is a vat's exit breaker (see
   *   {@link FabricBreaker.makeExit}); `false` by default.
   */
  constructor(iota, bindingName = null, exit = false) {
    super(iota);
    this.#bindingName = bindingName;
    this.#exit        = exit;
  }

  //
  // Instance members
  //

  /**
   * @returns {boolean} Whether this is a vat's exit breaker (see
   * {@link FabricBreaker.makeExit}).
   */
  get isExit() {
    return this.#exit;
  }

  /**
   * Gets what an escape by this breaker produces, if the given thrown value
   * is one: so the block which made this breaker catches what its own
   * breaker's `break` throws, and nothing else.
   *
   * @param {*} thrown A value which was thrown.
   * @returns {?{ value: ?BaseFabricValue }} What the escape produces (`value`
   *   is `null` for `void`), or `null` if `thrown` is not an escape by this
   *   breaker.
   */
  breakOf(thrown) {
    return ((thrown instanceof BreakSignal) && (thrown.breaker === this))
      ? { value: thrown.value }
      : null;
  }

  /**
   * Gets the exit status an escape by this breaker gives, if this is a
   * vat's exit breaker and the given thrown value is an escape by it: what
   * the context which runs a program catches at the program's top.
   *
   * @param {*} thrown A value which was thrown.
   * @returns {?number} The status, 0 through 255 (0 for an escape given no
   *   value), or `null` if `thrown` is not an escape by this breaker or this
   *   is not an exit breaker.
   */
  exitStatusOf(thrown) {
    const broken = this.#exit ? this.breakOf(thrown) : null;

    if (broken === null) {
      return null;
    }

    // Checked by `break` already.
    return (broken.value === null)
      ? 0
      : Number(/** @type {FabricInt} */ (broken.value).value);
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
   * made this breaker, which then produces the given value, or `void`. It
   * never returns.
   *
   * @param {?BaseFabricValue} [value] The value to produce, or `null` (the
   *   default, which is also what no argument is) for `void`. An optional
   *   argument (see `_prot_optArgs()`).
   * @returns {never} Never returns.
   * @throws {FlanRuntimeError} Thrown if the block which made this
   *   breaker has finished.
   */
  _model_break(value = null) {
    if (!this.#active) {
      throw FlanRuntimeError.breakerFinished(this.#bindingName);
    }

    if (this.#exit && (value !== null)) {
      if (!(value instanceof FabricInt)) {
        throw FlanRuntimeError.methodArgClass(
          'break', 1, 'Int', value.className);
      }

      const status = value.value;

      if ((status < 0n) || (status > FabricBreaker.MAX_EXIT_STATUS)) {
        throw FlanRuntimeError.methodArgRange(
          'break', 1, 0n, FabricBreaker.MAX_EXIT_STATUS, status);
      }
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

  /** @type {string} The name a vat's exit breaker is bound to. */
  static EXIT_NAME = 'exit';

  /**
   * @type {bigint} The sequence number of a vat's exit breaker's `iota`: its
   * place among the built-in objects (see `BuiltIns`), the same in every
   * vat, each vat's breaker its own.
   */
  static EXIT_SEQUENCE = -15n;

  /** @type {bigint} The largest exit status. */
  static MAX_EXIT_STATUS = 255n;

  /**
   * Makes a vat's exit breaker: a breaker bound to `exit`, whose `break`
   * takes an exit status (an `int` from 0 to 255, or none for 0), and whose
   * escape the context running a program catches at the program's top
   * ({@link #exitStatusOf}).
   *
   * @param {FabricIota} iota The breaker's `iota`.
   * @returns {FabricBreaker} The breaker.
   */
  static makeExit(iota) {
    return new FabricBreaker(iota, FabricBreaker.EXIT_NAME, true);
  }

  /**
   * Makes a vat's own exit breaker, with the `iota` of its place among the
   * built-in objects ({@link FabricBreaker.EXIT_SEQUENCE}).
   *
   * @returns {FabricBreaker} The breaker.
   */
  static makeVatExit() {
    return FabricBreaker.makeExit(IotaFactory.builtIn(
      FabricBreaker.EXIT_SEQUENCE, FabricBreaker.EXIT_NAME));
  }

  /**
   * Gets the breaker whose escape a thrown value is, if it is one: what a
   * call of any breaker's `break` throws.
   *
   * @param {*} thrown A value which was thrown.
   * @returns {?FabricBreaker} The breaker, or `null` if `thrown` is no
   *   breaker's escape.
   */
  static escapeBreakerElseNull(thrown) {
    return (thrown instanceof BreakSignal) ? thrown.breaker : null;
  }

  static {
    this._prot_optArgs('break', 1);
    Object.freeze(this);
  }
}
