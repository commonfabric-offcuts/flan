import { FabrivalArgumentError } from '@this/error';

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
      throw FabrivalArgumentError.mustBe('unit', 'FabricSymbol');
    } else if (!((value instanceof FabricInt)
        || (value instanceof FabricFloat))) {
      throw FabrivalArgumentError.mustBeOneOf(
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
   * @override
   * @param {BaseFabricValue} other The value to compare with, a `quant`.
   * @returns {boolean} `true` iff the two units are equal, the two numbers
   *   are of one type, and the numbers are equal by the intra-type rule of
   *   that type. So two quants of one unit whose numbers are `float`s compare
   *   as the `float`s do (`nan` is equal to nothing, and `-0.` to `0.`), and
   *   one with an `int` is not equal to one with a `float`, which is no
   *   error: the two are both quants.
   */
  _impl_equalsIntraType(other) {
    const { unit, value } = /** @type {FabricQuant} */ (other);

    return this.#unit.equals(unit)
      && (this.#value.typeName === value.typeName)
      && this.#value.equalsIntraType(value);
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
