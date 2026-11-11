import { FabrivalArgumentError } from '@this/error';
import { StackOverflow } from '@this/util';

import { BaseFabricValue } from '#x/BaseFabricValue';

/**
 * A `FabricValue` of type `integer`: a whole number of arbitrary size, held
 * as a `bigint`.
 */
export class FabricInteger extends BaseFabricValue {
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
      throw FabrivalArgumentError.mustBe('value', 'bigint');
    }

    this.#value = value;
  }

  /** @returns {bigint} The value. */
  get value() {
    return this.#value;
  }

  /** @override */
  _impl_equals(other) {
    return this.#value === other.value;
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'integer';

  /**
   * @type {number} The value of {@link #MAX_BITS}, which a unit test may
   * lower (see {@link #_testing_withMaxBits}).
   */
  static #maxBits = 2 ** 30;

  /**
   * @type {number} A bit length that every engine's `bigint` holds; see
   * {@link #SURE_BITS}.
   */
  static #ENGINE_SURE_BITS = 2 ** 16;

  /**
   * @returns {number} The most bits the magnitude of an integer can have in
   * this implementation, and so of the count a temporal type holds: 2^30
   * (1,073,741,824), the bound on a `bigint` of V8, the engine of Node and
   * of Chromium. Not a rule of the data model. A reader refuses a larger
   * integer with an error of its own, before making it where its digits or
   * bytes show it to be too large; see {@link #convertWithin}. (A getter
   * only so that a unit test can lower the limit in effect, as no test can
   * make integers this large.)
   */
  static get MAX_BITS() {
    return FabricInteger.#maxBits;
  }

  /**
   * @returns {number} The most bits an integer can have and surely be within
   * {@link #MAX_BITS} and the engine's bound, so that one known to have no
   * more can be made with no checks around it (rather than by
   * {@link #convertWithin}): the lesser of the limit and a length every
   * engine's `bigint` holds.
   */
  static get SURE_BITS() {
    return Math.min(FabricInteger.#ENGINE_SURE_BITS, FabricInteger.#maxBits);
  }

  /**
   * Makes the value of an integer by converting its digits or bytes, whose
   * count bounds the bit length of its magnitude, refusing an integer whose
   * magnitude is longer than {@link #MAX_BITS}: before converting, if its
   * least possible length is longer; after converting, if its greatest
   * possible length is longer and the result is; and, for an engine whose
   * bound is lower than the limit, if the engine refuses the conversion.
   * V8 refuses a conversion from text as a `SyntaxError`, and arithmetic as
   * a `RangeError`; each is taken as the engine's refusal, and anything else
   * thrown is rethrown, as is the engine's stack overflow (which is also a
   * `RangeError` or a `SyntaxError` in V8, and which a conversion can throw
   * if a caller leaves it too little of the stack; see `StackOverflow`). So
   * the conversion must be one that runs no code of its own and can fail in
   * no other way, as `BigInt()` of digits already checked against the
   * syntax.
   *
   * @param {() => bigint} convert The conversion.
   * @param {number} leastBits The least bit length the result can have.
   * @param {number} mostBits The greatest bit length the result can have.
   * @param {() => Error} makeError Makes the error for a refusal.
   * @returns {bigint} The value.
   */
  static convertWithin(convert, leastBits, mostBits, makeError) {
    const maxBits = FabricInteger.#maxBits;

    if (leastBits > maxBits) {
      throw makeError();
    }

    let result;

    try {
      result = convert();
    } catch (e) {
      if (((e instanceof RangeError) || (e instanceof SyntaxError))
          && !StackOverflow.isOverflow(e)) {
        throw makeError();
      }
      throw e;
    }

    if ((mostBits > maxBits)
        && !FabricInteger.#isWithinBits(result, maxBits)) {
      throw makeError();
    }

    return result;
  }

  /**
   * Constructs an instance from a JS `number` or `bigint`.
   *
   * @param {number|bigint} value The value. A `number` must be an integer.
   * @returns {FabricInteger} The instance.
   */
  static from(value) {
    return new FabricInteger((typeof value === 'bigint') ? value : BigInt(value));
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

  /**
   * Runs a function with {@link #MAX_BITS} lowered, for a unit test of a
   * check against the limit, which cannot make integers of the real size.
   * The limit is restored when the function returns or throws.
   *
   * @param {number} maxBits The limit in effect while the function runs.
   * @param {() => *} fn The function.
   * @returns {*} What the function returns.
   */
  static _testing_withMaxBits(maxBits, fn) {
    const saved = FabricInteger.#maxBits;

    FabricInteger.#maxBits = maxBits;

    try {
      return fn();
    } finally {
      FabricInteger.#maxBits = saved;
    }
  }

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
