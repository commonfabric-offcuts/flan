import { FlanArgError, FlanRuntimeError } from '@this/error';
import { MessageText } from '@this/text-syntax';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricChar } from '#x/FabricChar';
import { FabricFloat } from '#x/FabricFloat';

/**
 * A `FabricValue` of type `int`: a whole number of arbitrary size, held
 * as a `bigint`.
 */
export class FabricInt extends BaseFabricValue {
  /** @type {bigint} The value. */
  #value;

  /**
   * Constructs an instance.
   *
   * @param {bigint} value The value.
   */
  constructor(value) {
    super();

    if (typeof value !== 'bigint') {
      throw FlanArgError.mustBe('value', 'bigint');
    }

    this.#value = value;
  }

  //
  // Instance members
  //

  /** @returns {bigint} The value. */
  get value() {
    return this.#value;
  }

  /** @override */
  _impl_equals(other) {
    return this.#value === other.value;
  }

  /**
   * Numeric order.
   *
   * @override
   */
  _impl_compare(other) {
    const { value } = /** @type {FabricInt} */ (other);

    if (this.#value === value) {
      return 0;
    }

    return (this.#value < value) ? -1 : 1;
  }

  /**
   * The model method `op +`: with no argument, what the prefix operator `+`
   * calls, this value itself; with one, what the binary operator `+` calls
   * (through the intrinsics object), the sum of this value and the other.
   *
   * @param {?BaseFabricValue} [other] The other value, or `null` for none.
   * @returns {FabricInt} The result.
   */
  ['_model_op +'](other = null) {
    if (other === null) {
      return this;
    }

    const value = FabricInt.#otherValue(other, 'add');
    const bits  = Math.max(FabricInt.#bitsOf(this.#value),
      FabricInt.#bitsOf(value)) + 1;

    return FabricInt.#within(() => this.#value + value, 0, bits);
  }

  /**
   * The model method `op -`: with no argument, what the prefix operator `-`
   * calls, the negation of this value (whose magnitude is this value's, so
   * it is within `MAX_BITS` as this value is); with one, what the binary
   * operator `-` calls (through the intrinsics object), the difference of
   * this value and the other.
   *
   * @param {?BaseFabricValue} [other] The other value, or `null` for none.
   * @returns {FabricInt} The result.
   */
  ['_model_op -'](other = null) {
    if (other === null) {
      return new FabricInt(-this.#value);
    }

    const value = FabricInt.#otherValue(other, 'subtract');
    const bits  = Math.max(FabricInt.#bitsOf(this.#value),
      FabricInt.#bitsOf(value)) + 1;

    return FabricInt.#within(() => this.#value - value, 0, bits);
  }

  /**
   * The model method `op *`, which the binary operator `*` calls (through
   * the intrinsics object): the product of this value and the other. A
   * product's bit length is the sum of its factors' or one less, so one
   * certain to be past the limit is refused before it is made.
   *
   * @param {BaseFabricValue} other The other value.
   * @returns {FabricInt} The result.
   */
  ['_model_op *'](other) {
    const value = FabricInt.#otherValue(other, 'multiply');
    const a     = FabricInt.#bitsOf(this.#value);
    const b     = FabricInt.#bitsOf(value);
    const least = ((a === 0) || (b === 0)) ? 0 : (a + b - 1);

    return FabricInt.#within(() => this.#value * value, least, a + b);
  }

  /**
   * The model method `op /`, which the binary operator `/` calls (through
   * the intrinsics object): the quotient of this value and the other,
   * truncated toward zero (so `-7 / 2` is `-3`). Its magnitude is at most
   * this value's.
   *
   * @param {BaseFabricValue} other The other value.
   * @returns {FabricInt} The result.
   */
  ['_model_op /'](other) {
    const value = FabricInt.#otherValue(other, 'divide');

    if (value === 0n) {
      throw FlanRuntimeError.divisionByZero();
    }

    return new FabricInt(this.#value / value);
  }

  /**
   * The model method `op %`, which the binary operator `%` calls (through
   * the intrinsics object): the remainder of dividing this value by the
   * other, which has this value's sign, as the quotient of `op /` is
   * truncated toward zero (so `-7 % 2` is `-1` and `7 % -2` is `1`). Its
   * magnitude is less than the other's.
   *
   * @param {BaseFabricValue} other The other value.
   * @returns {FabricInt} The result.
   */
  ['_model_op %'](other) {
    const value = FabricInt.#otherValue(other, 'take the remainder of');

    if (value === 0n) {
      throw FlanRuntimeError.divisionByZero();
    }

    return new FabricInt(this.#value % value);
  }

  /**
   * The model method `op **`, which the binary operator `**` calls (through
   * the intrinsics object): this value raised to the power of the other,
   * which must not be negative (`0 ** 0` is `1`). A power's bit length is
   * close to the exponent times the base's binary logarithm, so one certain
   * to be past the limit is refused before it is made, however large the
   * exponent.
   *
   * @param {BaseFabricValue} other The exponent.
   * @returns {FabricInt} The result.
   */
  ['_model_op **'](other) {
    const exponent = FabricInt.#otherValue(other, 'exponentiate');
    const base     = this.#value;

    if (exponent < 0n) {
      throw FlanRuntimeError.negativeExponent(exponent);
    } else if (exponent === 0n) {
      return new FabricInt(1n);
    } else if ((base === 0n) || (base === 1n)) {
      return this;
    } else if (base === -1n) {
      return new FabricInt(((exponent % 2n) === 0n) ? 1n : -1n);
    }

    // `|base| >= 2`, so the result has more bits than the exponent: an
    // exponent past the limit is refused without converting it.
    const maxBits = FabricInt.MAX_BITS;

    if (exponent >= BigInt(maxBits)) {
      throw FlanRuntimeError.intTooLarge(maxBits);
    }

    // The estimate is within a small fraction of a bit for any exponent
    // under the limit; the margin covers that, and the bounds are checked
    // as for the other operators.
    const estimate = Number(exponent) * FabricInt.#log2Of(base);
    const least    = Math.max(0, Math.floor(estimate - 2));
    const most     = Math.ceil(estimate + 2);

    return FabricInt.#within(() => base ** exponent, least, most);
  }

  /**
   * The model method `op <<`, which the binary operator `<<` calls (through
   * the intrinsics object): this value shifted left by the other's number of
   * bits, that is, times two to that power; a negative amount shifts right
   * instead, as `>>` does. A result certain to be past the limit is refused
   * before it is made, however large the amount.
   *
   * @param {BaseFabricValue} other The number of bits.
   * @returns {FabricInt} The result.
   */
  ['_model_op <<'](other) {
    return this.#shifted(FabricInt.#otherValue(other, 'shift'));
  }

  /**
   * The model method `op >>`, which the binary operator `>>` calls (through
   * the intrinsics object): this value shifted right by the other's number
   * of bits, as an unbounded two's complement, so the quotient by two to that
   * power rounded toward negative infinity (`-5 >> 1` is `-3`); a negative
   * amount shifts left instead, as `<<` does.
   *
   * @param {BaseFabricValue} other The number of bits.
   * @returns {FabricInt} The result.
   */
  ['_model_op >>'](other) {
    return this.#shifted(-FabricInt.#otherValue(other, 'shift'));
  }

  /**
   * The model method `op &`, which the binary operator `&` calls (through the
   * intrinsics object): the bitwise "and" of this value and the other, read
   * as unbounded two's complements.
   *
   * @param {BaseFabricValue} other The other value.
   * @returns {FabricInt} The result.
   */
  ['_model_op &'](other) {
    const value = FabricInt.#otherValue(other, 'bitwise-and');

    return this.#bitwise(() => this.#value & value, value);
  }

  /**
   * The model method `op ^`, which the binary operator `^` calls (through the
   * intrinsics object): the bitwise "exclusive or" of this value and the
   * other, read as unbounded two's complements.
   *
   * @param {BaseFabricValue} other The other value.
   * @returns {FabricInt} The result.
   */
  ['_model_op ^'](other) {
    const value = FabricInt.#otherValue(other, 'bitwise-xor');

    return this.#bitwise(() => this.#value ^ value, value);
  }

  /**
   * The model method `op |`, which the binary operator `|` calls (through the
   * intrinsics object): the bitwise "or" of this value and the other, read
   * as unbounded two's complements.
   *
   * @param {BaseFabricValue} other The other value.
   * @returns {FabricInt} The result.
   */
  ['_model_op |'](other) {
    const value = FabricInt.#otherValue(other, 'bitwise-or');

    return this.#bitwise(() => this.#value | value, value);
  }

  /**
   * @returns {FabricInt} The model method `op ~`, which the prefix operator
   * `~` calls: the bitwise "not" (ones' complement) of this value, read as
   * an unbounded two's complement, which is `-n - 1` for the value `n`.
   */
  ['_model_op ~']() {
    return new FabricInt(~this.#value);
  }

  /**
   * The model method `op as`, which the coercion operator `as` calls (see the
   * intrinsics object's `infix as`): given the class `Float`, this value as a
   * `float`, exactly, so only a value which a `float` holds exactly converts;
   * given the class `Char`, the `char` whose code point this is; and given
   * anything else, `void`, which is not an answer (the coercion goes on to the
   * target's side).
   *
   * @param {BaseFabricValue} cls What to convert to.
   * @returns {?(FabricChar|FabricFloat)} The converted value, or `null`
   *   (`void`) for no answer.
   * @throws {FlanRuntimeError} Thrown if the class is `Float` and this
   *   value is too large for a `float` to hold it exactly, or if the class is
   *   `Char` and this value is not a code point.
   */
  ['_model_op as'](cls) {
    const value = this.#value;

    switch (BaseFabricValue.typeNameOfTargetElseNull(cls)) {
      case FabricChar.TYPE_NAME: {
        return FabricChar.forAs(this, value);
      }

      case FabricFloat.TYPE_NAME: {
        break;
      }

      default: {
        return null;
      }
    }

    const result = Number(value);

    if (!(Number.isFinite(result) && (BigInt(result) === value))) {
      throw FlanRuntimeError.cannotConvertExactly(
        this.className, 'Float',
        `${MessageText.intOrIt(value)} is too large to be exact`);
    }

    return new FabricFloat(result);
  }

  /**
   * Computes a bitwise "and", "or", or "exclusive or" of this value and
   * another. The result's magnitude has at most one bit more than the
   * longer operand's, so only a result near the limit is checked.
   *
   * @param {() => bigint} compute The computation.
   * @param {bigint} other The other operand.
   * @returns {FabricInt} The result.
   */
  #bitwise(compute, other) {
    const most = Math.max(
      FabricInt.#bitsOf(this.#value), FabricInt.#bitsOf(other)) + 1;

    return FabricInt.#within(compute, 0, most);
  }

  /**
   * Shifts this value left by a number of bits, or right by a negative
   * number. A left shift's result has exactly the value's bit length plus
   * the amount, so one past the limit is refused before it is made; a right
   * shift by at least the value's bit length is `0`, or `-1` for a negative
   * value, without shifting.
   *
   * @param {bigint} amount The number of bits, positive to shift left.
   * @returns {FabricInt} The result.
   */
  #shifted(amount) {
    const value = this.#value;
    const bits  = FabricInt.#bitsOf(value);

    if ((value === 0n) || (amount === 0n)) {
      return this;
    } else if (amount < 0n) {
      return (-amount >= BigInt(bits))
        ? new FabricInt((value < 0n) ? -1n : 0n)
        : new FabricInt(value >> -amount);
    }

    const maxBits = FabricInt.MAX_BITS;

    if (amount >= BigInt(maxBits)) {
      throw FlanRuntimeError.intTooLarge(maxBits);
    }

    const total = bits + Number(amount);

    return FabricInt.#within(() => value << amount, total, total);
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'int';

  /**
   * @type {number} The value of {@link #MAX_BITS}, which a unit test may
   * lower (see {@link #_testing_withMaxBits}).
   */
  static #maxBits = 2 ** 19;

  /**
   * @type {number} A bit length that every engine's `bigint` holds; see
   * {@link #SURE_BITS}.
   */
  static #ENGINE_SURE_BITS = 2 ** 16;

  /**
   * @returns {number} The most bits the magnitude of an integer can have in
   * this implementation: 2^19 (524,288), half the least of the major engines'
   * bounds on a `bigint`: 2^20 bits in SpiderMonkey (Firefox; its
   * `BigInt::MaxBitLength`) and in JavaScriptCore (Safari; its
   * `JSBigInt::maxLengthBits`), against about 2^30 in V8 (Node, Chromium). The
   * margin keeps this limit within each engine's as they change, and keeps a
   * result just past the limit (which is computed before it is checked; see
   * {@link #convertWithin}) within them too. Not a rule of the data model.
   * A reader throws a syntax error of its own for a larger integer, before
   * making it where its digits or bytes show it to be too large; see
   * {@link #convertWithin}. (A getter only so that a unit test can lower the
   * limit in effect, as no test can make integers this large.)
   */
  static get MAX_BITS() {
    return FabricInt.#maxBits;
  }

  /**
   * @returns {number} The most bits an integer can have and surely be within
   * {@link #MAX_BITS} and the engine's bound, so that one known to have no
   * more can be made with no checks around it (rather than by
   * {@link #convertWithin}): the lesser of the limit and a length every
   * engine's `bigint` holds.
   */
  static get SURE_BITS() {
    return Math.min(FabricInt.#ENGINE_SURE_BITS, FabricInt.#maxBits);
  }

  /**
   * Makes the value of an integer by converting its digits or bytes, whose
   * count bounds the bit length of its magnitude, throwing the error
   * `makeError` makes for an integer whose magnitude is longer than
   * {@link #MAX_BITS}: before converting, if its least possible length is
   * longer; and after converting, if its greatest possible length is longer and
   * the result is. The conversion itself is the engine's, and an engine that
   * cannot convert one within the limit (as V8 cannot convert decimal digits
   * past a count a little short of it) throws its own error, which is not
   * caught here.
   *
   * @param {() => bigint} convert The conversion.
   * @param {number} leastBits The least bit length the result can have.
   * @param {number} mostBits The greatest bit length the result can have.
   * @param {() => Error} makeError Makes the error for an integer past the
   *   limit.
   * @returns {bigint} The value.
   */
  static convertWithin(convert, leastBits, mostBits, makeError) {
    const maxBits = FabricInt.#maxBits;

    if (leastBits > maxBits) {
      throw makeError();
    }

    const result = convert();

    if ((mostBits > maxBits)
        && !FabricInt.#isWithinBits(result, maxBits)) {
      throw makeError();
    }

    return result;
  }

  /**
   * Constructs an instance from a JS `number` or `bigint`.
   *
   * @param {number|bigint} value The value. A `number` must be an integer.
   * @returns {FabricInt} The instance.
   */
  static from(value) {
    return new FabricInt((typeof value === 'bigint') ? value : BigInt(value));
  }

  /**
   * Runs a function with {@link #MAX_BITS} lowered, for a unit test of a
   * check against the limit, which cannot make integers of the real size.
   * Restores the limit when the function returns or throws.
   *
   * @param {number} maxBits The limit in effect while the function runs.
   * @param {() => *} fn The function.
   * @returns {*} What the function returns.
   */
  static _testing_withMaxBits(maxBits, fn) {
    const saved = FabricInt.#maxBits;

    FabricInt.#maxBits = maxBits;

    try {
      return fn();
    } finally {
      FabricInt.#maxBits = saved;
    }
  }

  /**
   * Gets the bit length of the magnitude of a `bigint`: `0` for zero.
   *
   * @param {bigint} value The value.
   * @returns {number} The bit length.
   */
  static #bitsOf(value) {
    if (value === 0n) {
      return 0;
    }

    const hex = ((value < 0n) ? -value : value).toString(16);

    return ((hex.length - 1) * 4)
      + Number.parseInt(hex[0], 16).toString(2).length;
  }

  /**
   * Gets the binary logarithm of the magnitude of a nonzero `bigint`, from
   * its leading 53 bits and its bit length, so to within the precision of a
   * `number`.
   *
   * @param {bigint} value The value.
   * @returns {number} The logarithm.
   */
  static #log2Of(value) {
    const magnitude = (value < 0n) ? -value : value;
    const shift     = Math.max(0, FabricInt.#bitsOf(magnitude) - 53);

    return Math.log2(Number(magnitude >> BigInt(shift))) + shift;
  }

  /**
   * Gets the `bigint` of an arithmetic operation's other operand, which
   * must be an `int` too.
   *
   * @param {BaseFabricValue} other The other operand.
   * @param {string} verb What the operation does, for the error.
   * @returns {bigint} Its value.
   */
  static #otherValue(other, verb) {
    if (other instanceof FabricInt) {
      return other.#value;
    }

    throw FlanRuntimeError.cannotCombineClasses(
      verb, 'Int', other.className);
  }

  /**
   * Computes an arithmetic result which must be within {@link #MAX_BITS}, as
   * {@link #convertWithin} does, throwing the runtime error for one which is
   * not.
   *
   * @param {() => bigint} compute The computation.
   * @param {number} leastBits The least bit length the result can have.
   * @param {number} mostBits The greatest bit length the result can have.
   * @returns {FabricInt} The result.
   */
  static #within(compute, leastBits, mostBits) {
    return new FabricInt(FabricInt.convertWithin(compute, leastBits,
      mostBits, () => FlanRuntimeError.intTooLarge(FabricInt.MAX_BITS)));
  }

  /**
   * Indicates whether the magnitude of a `bigint` has at most the given
   * number of bits, without making a copy of a non-negative one.
   *
   * @param {bigint} value The value.
   * @param {number} bits The number of bits.
   * @returns {boolean} `true` iff so.
   */
  static #isWithinBits(value, bits) {
    const shift = BigInt(bits);

    // A negative value's magnitude is within the bits when the value is at
    // least `-(2 ** bits - 1)`, that is, when one less is at least
    // `-(2 ** bits)`.
    return (value >= 0n)
      ? ((value >> shift) === 0n)
      : (((value - 1n) >> shift) === -1n);
  }

  static {
    this._prot_register();
    this._prot_optArgs('op +', 1);
    this._prot_optArgs('op -', 1);
    Object.freeze(this);
  }
}
