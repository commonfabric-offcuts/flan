import { FabrivalArgError, FabrivalRuntimeError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricFloat } from '#x/FabricFloat';
import { FabricInt } from '#x/FabricInt';
import { FabricSymbol } from '#x/FabricSymbol';

/**
 * A `FabricValue` of type `quant` (a quantity): a unit, a `symbol` whose
 * string names it, paired with a number, an `int` or a `float`, any `float`
 * included. Nothing here interprets a unit: two quants are equal exactly when
 * their units are and their numbers are, so a quant with an `int` is never
 * equal to one with a `float`.
 */
export class FabricQuant extends BaseFabricValue {
  /** @type {FabricSymbol} The unit. */
  #unit;

  /** @type {FabricInt|FabricFloat} The number. */
  #value;

  /**
   * Constructs an instance.
   *
   * @param {FabricSymbol} unit The unit.
   * @param {FabricInt|FabricFloat} value The number.
   */
  constructor(unit, value) {
    super();

    if (!(unit instanceof FabricSymbol)) {
      throw FabrivalArgError.mustBe('unit', 'FabricSymbol');
    } else if (!((value instanceof FabricInt)
        || (value instanceof FabricFloat))) {
      throw FabrivalArgError.mustBeOneOf(
        'value', ['FabricInt', 'FabricFloat']);
    }

    this.#unit  = unit;
    this.#value = value;
  }

  //
  // Instance members
  //

  /**
   * @returns {FabricSymbol} The unit. Its text, the symbol's `string`, is the
   * unit's name.
   */
  get unit() {
    return this.#unit;
  }

  /** @returns {FabricInt|FabricFloat} The number. */
  get value() {
    return this.#value;
  }

  /** @override */
  _impl_equals(other) {
    return this.#unit.equals(other.unit) && this.#value.equals(other.value);
  }

  /**
   * Order by unit, and then by number (an `int` before a `float`, as any
   * two values of those types are).
   *
   * @override
   */
  _impl_compare(other) {
    const { unit, value } = /** @type {FabricQuant} */ (other);

    return this.#unit.compare(unit) || this.#value.compare(value);
  }

  /**
   * As the two numbers are equal by the intra-type rule, so that two
   * `float`s compare as `float`s do. Two of different units are an error, as
   * are two whose numbers are an `int` and a `float`. This is the one type
   * with parts whose intra-type comparisons are not its inter-type ones.
   *
   * @override
   */
  _impl_equalsIntraType(other) {
    const { unit, value } = /** @type {FabricQuant} */ (other);

    if (!this.#unit.equals(unit)) {
      throw FabrivalRuntimeError.cannotCompareUnits(
        this.#unit.string, unit.string);
    }

    return this.#value.equalsIntraType(value);
  }

  /**
   * As the two numbers are ordered by the intra-type rule, with the errors
   * of {@link #_impl_equalsIntraType}.
   *
   * @override
   */
  _impl_compareIntraType(other) {
    const { unit, value } = /** @type {FabricQuant} */ (other);

    if (!this.#unit.equals(unit)) {
      throw FabrivalRuntimeError.cannotCompareUnits(
        this.#unit.string, unit.string);
    }

    return this.#value.compareIntraType(value);
  }

  /** @returns {FabricSymbol} The model method `get unit`: the unit. */
  ['_model_get unit']() {
    return this.#unit;
  }

  /**
   * @returns {FabricInt|FabricFloat} The model method `get value`: the
   * number.
   */
  ['_model_get value']() {
    return this.#value;
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'quant';

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
