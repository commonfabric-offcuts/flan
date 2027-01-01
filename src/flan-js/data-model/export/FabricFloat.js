import { FlanArgError, FlanRuntimeError } from '@this/error';
import { FloatPow } from '@this/util';

import { BaseFabricValue } from '#x/BaseFabricValue';

/**
 * A `FabricValue` of type `float`: an IEEE 754 64-bit floating-point number,
 * held as a JS `number`, including the non-finite values.
 */
export class FabricFloat extends BaseFabricValue {
  /** @type {number} The value. */
  #value;

  /**
   * Constructs an instance.
   *
   * @param {number} value The value.
   */
  constructor(value) {
    super();

    if (typeof value !== 'number') {
      throw FlanArgError.mustBe('value', 'number');
    }

    this.#value = value;
  }

  //
  // Instance members
  //

  /** @returns {number} The value. */
  get value() {
    return this.#value;
  }

  /** @override */
  _impl_equals(other) {
    return Object.is(this.#value, other.value);
  }

  /**
   * Numeric order, with `-0.0` before `0.0`, and `nan` after every other
   * value, positive infinity included (and equal to itself, as in
   * {@link #_impl_equals}). Based on Java's `Double.compareTo()`, which
   * orders `double`s so (see this package's `README.md`).
   *
   * @override
   */
  _impl_compare(other) {
    const mine      = this.#value;
    const { value } = /** @type {FabricFloat} */ (other);

    if (Object.is(mine, value)) {
      return 0;
    } else if (Number.isNaN(mine)) {
      return 1;
    } else if (Number.isNaN(value)) {
      return -1;
    } else if (mine !== value) {
      return (mine < value) ? -1 : 1;
    }

    // The two zeros.
    return Object.is(mine, -0) ? -1 : 1;
  }

  /**
   * Equality per IEEE 754: `nan` is equal to nothing, itself included, and
   * `-0.0` is equal to `0.0`.
   *
   * @override
   */
  _impl_equalsIntraType(other) {
    const { value } = /** @type {FabricFloat} */ (other);

    return this.#value === value;
  }

  /**
   * The order of IEEE 754: `nan` is unordered with every `float`,
   * itself included, and `-0.0` is equal to `0.0`.
   *
   * @override
   */
  _impl_compareIntraType(other) {
    const mine      = this.#value;
    const { value } = /** @type {FabricFloat} */ (other);

    if (mine < value) {
      return -1;
    } else if (mine > value) {
      return 1;
    }

    return (mine === value) ? 0 : NaN;
  }

  /**
   * The model method `op +`: with no argument, what the prefix operator `+`
   * calls, this value itself; with one, what the binary operator `+` calls
   * (through the intrinsics object), the sum of this value and the other,
   * as IEEE 754 (and JS) defines it.
   *
   * @param {?BaseFabricValue} [other] The other value, or `null` for none.
   * @returns {FabricFloat} The result.
   */
  ['_model_op +'](other = null) {
    if (other === null) {
      return this;
    }

    return new FabricFloat(this.#value + FabricFloat.#otherValue(other, 'add'));
  }

  /**
   * The model method `op -`: with no argument, what the prefix operator `-`
   * calls, the negation of this value, as IEEE 754 defines it (flipping the
   * sign, so that `0.0` and `-0.0` are each the other's negation, as are the
   * infinities, and `nan`'s is `nan`); with one, what the binary operator `-`
   * calls (through the intrinsics object), the difference of this value and
   * the other.
   *
   * @param {?BaseFabricValue} [other] The other value, or `null` for none.
   * @returns {FabricFloat} The result.
   */
  ['_model_op -'](other = null) {
    if (other === null) {
      return new FabricFloat(-this.#value);
    }

    return new FabricFloat(
      this.#value - FabricFloat.#otherValue(other, 'subtract'));
  }

  /**
   * The model method `op *`, which the binary operator `*` calls (through
   * the intrinsics object): the product of this value and the other, as IEEE
   * 754 (and JS) defines it.
   *
   * @param {BaseFabricValue} other The other value.
   * @returns {FabricFloat} The result.
   */
  ['_model_op *'](other) {
    return new FabricFloat(
      this.#value * FabricFloat.#otherValue(other, 'multiply'));
  }

  /**
   * The model method `op /`, which the binary operator `/` calls (through
   * the intrinsics object): the quotient of this value and the other, as
   * IEEE 754 (and JS) defines it, so that dividing by zero gives an infinity
   * or `nan`, not an error.
   *
   * @param {BaseFabricValue} other The other value.
   * @returns {FabricFloat} The result.
   */
  ['_model_op /'](other) {
    return new FabricFloat(
      this.#value / FabricFloat.#otherValue(other, 'divide'));
  }

  /**
   * The model method `op %`, which the binary operator `%` calls (through
   * the intrinsics object): the remainder of dividing this value by the
   * other, as JS's `%` defines it: it has this value's sign, a divisor of
   * zero or an infinite dividend gives `nan`, and an infinite divisor gives
   * this value.
   *
   * @param {BaseFabricValue} other The other value.
   * @returns {FabricFloat} The result.
   */
  ['_model_op %'](other) {
    return new FabricFloat(
      this.#value % FabricFloat.#otherValue(other, 'take the remainder of'));
  }

  /**
   * The model method `op **`, which the binary operator `**` calls (through
   * the intrinsics object): this value raised to the power of the other,
   * correctly rounded, as {@link FloatPow} computes it. Its special cases are
   * exactly those of ECMA-262's `Number::exponentiate`, which differ from
   * IEEE 754's `pow` in three: `1.0 ** nan` is `nan` (IEEE gives `1.0`), and
   * `1.0` or `-1.0` to an infinite power is `nan` (IEEE gives `1.0`).
   *
   * @param {BaseFabricValue} other The exponent.
   * @returns {FabricFloat} The result.
   */
  ['_model_op **'](other) {
    return new FabricFloat(FloatPow.pow(
      this.#value, FabricFloat.#otherValue(other, 'exponentiate')));
  }

  /**
   * The model method `op as`, which the coercion operator `as` calls (see the
   * intrinsics object's `infix as`): given the class `Int`, this value as an
   * `int`, exactly, so only a finite, integral value converts (a lossy
   * conversion is spelled out, as `x.round() as Int`); and given
   * anything else, `void`, which is not an answer (the coercion goes on to the
   * target's side).
   *
   * @param {BaseFabricValue} cls What to convert to.
   * @returns {?BaseFabricValue} The `int`, or `null` (`void`) for no
   *   answer.
   * @throws {FlanRuntimeError} Thrown if the class is `Int` and this
   *   value is not finite or not integral.
   */
  ['_model_op as'](cls) {
    if (BaseFabricValue.typeNameOfTargetElseNull(cls) !== 'int') {
      return null;
    }

    const value = this.#value;

    if (!Number.isFinite(value)) {
      throw FlanRuntimeError.cannotConvertExactly(
        this.className, 'Int', Number.isNaN(value)
          ? '`nan` is not finite'
          : `\`${(value > 0) ? '' : '-'}infinity\` is not finite`);
    } else if (!Number.isInteger(value)) {
      throw FlanRuntimeError.cannotConvertExactly(
        this.className, 'Int', `\`${value}\` is not integral`);
    }

    // `FabricInt` imports this class, so this one makes its result by the
    // type-name registry, as the base class makes strings.
    const FabricInt = /** @type {*} */ (
      BaseFabricValue.classForTypeName('int'));

    return new FabricInt(BigInt(value));
  }

  /**
   * @returns {FabricFloat} The model method `ceil`: the least whole number
   * not less than this value, as JS's `Math.ceil()` gives it (so `nan` and
   * the infinities are themselves, and a value between `-1.0` and `0.0` gives
   * `-0.0`).
   */
  ['_model_ceil']() {
    return FabricFloat.#sameOrNew(this, Math.ceil(this.#value));
  }

  /**
   * @returns {FabricFloat} The model method `floor`: the greatest whole number
   * not more than this value, as JS's `Math.floor()` gives it (so `nan` and
   * the infinities are themselves).
   */
  ['_model_floor']() {
    return FabricFloat.#sameOrNew(this, Math.floor(this.#value));
  }

  /**
   * @returns {FabricFloat} The model method `round`: the nearest whole number,
   * as JS's `Math.round()` gives it: a value halfway between two whole
   * numbers goes to the greater (so `2.5` gives `3.0` and `-2.5` gives `-2.0`),
   * `nan` and the infinities are themselves, and a value from `-0.5` up to
   * `0.0` gives `-0.0`.
   */
  ['_model_round']() {
    return FabricFloat.#sameOrNew(this, Math.round(this.#value));
  }

  /**
   * @returns {FabricFloat} The model method `trunc`: the whole part of this
   * value, its fractional part dropped (toward zero), as JS's `Math.trunc()`
   * gives it (so `nan` and the infinities are themselves, and a value between
   * `-1.0` and `0.0` gives `-0.0`).
   */
  ['_model_trunc']() {
    return FabricFloat.#sameOrNew(this, Math.trunc(this.#value));
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'float';

  /**
   * Gets the JS value of the other operand of an arithmetic operator, which
   * must be a `float`.
   *
   * @param {BaseFabricValue} other The other operand.
   * @param {string} verb The operation, for the error message.
   * @returns {number} The value.
   */
  static #otherValue(other, verb) {
    if (other instanceof FabricFloat) {
      return other.#value;
    }

    throw FlanRuntimeError.cannotCombineClasses(
      verb, 'Float', other.className);
  }

  /**
   * Gives a value as a `float`, which is the given one when the value is the
   * same (so a rounding method that changes nothing makes no new value).
   *
   * @param {FabricFloat} original The value operated on.
   * @param {number} value The result.
   * @returns {FabricFloat} The result, as a `float`.
   */
  static #sameOrNew(original, value) {
    return Object.is(original.#value, value)
      ? original
      : new FabricFloat(value);
  }

  static {
    this._prot_register();
    this._prot_optArgs('op +', 1);
    this._prot_optArgs('op -', 1);
    Object.freeze(this);
  }
}
