import { FlanArgError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricInt } from '#x/FabricInt';

/** @typedef {import('#x/FabricString').FabricString} FabricString */

/**
 * A value of type `iota`: the least thing that has identity, per the
 * manual's runtime chapter. It holds a sequence number, which is its
 * identity, and is equal only to itself. It may also have a name, which says
 * what it is the `iota` of and identifies nothing: the `iota` of a built-in
 * object has one, and an `iota` a program makes has none. A vat makes
 * these, each with a number no other object of the vat has, which is what
 * makes the numbers identify them: its own objects' from its `IotaFactory`,
 * and those of the system's own things from `SystemIotas`. Nothing here checks
 * that, nor that a name is given to one `iota` only.
 */
export class FabricIota extends BaseFabricValue {
  /** @type {bigint} The sequence number. */
  #sequence;

  /** @type {?string} The name, or `null` if there is none. */
  #name;

  /** @type {boolean} Whether it is that of a thing every vat shares. */
  #isShared;

  /**
   * Constructs an instance.
   *
   * @param {bigint} sequence The sequence number.
   * @param {?string} [name] The name, or `null` (the default) for none.
   * @param {boolean} [isShared] Whether it is that of a thing every vat
   *   shares (see {@link #isShared}); `false` by default.
   */
  constructor(sequence, name = null, isShared = false) {
    super();

    if (typeof sequence !== 'bigint') {
      throw FlanArgError.mustBe('sequence', 'bigint');
    } else if ((name !== null) && (typeof name !== 'string')) {
      throw FlanArgError.mustBeOneOf('name', ['string', 'null']);
    }

    this.#sequence = sequence;
    this.#name     = name;
    this.#isShared = isShared;
  }

  //
  // Instance members
  //

  /**
   * @returns {boolean} Whether it is the `iota` of a thing which every vat
   * shares (see `SystemIotas`), so that it, and the thing, are the same in
   * each. The number does not tell: a vat has things of its own which are
   * numbered outside its sequence too.
   */
  get isShared() {
    return this.#isShared;
  }

  /** @returns {?string} The name, or `null` if there is none. */
  get name() {
    return this.#name;
  }

  /** @returns {bigint} The sequence number. */
  get sequence() {
    return this.#sequence;
  }

  /**
   * Compares this value with another `iota` which is not this one: never
   * equal, since an `iota` is equal only to itself.
   *
   * @override
   */
  _impl_equals(other_unused) {
    return false;
  }

  /**
   * Order by sequence number. The `iota`s of one vat each have a number of
   * their own, and those are the ones a program can compare; two made
   * directly with one number are unequal and yet neither before the other.
   *
   * @override
   */
  _impl_compare(other) {
    const { sequence } = /** @type {FabricIota} */ (other);

    if (this.#sequence === sequence) {
      return 0;
    }

    return (this.#sequence < sequence) ? -1 : 1;
  }

  /**
   * @returns {?FabricString} The model method `get name`: the name, or
   * `null`, which is to say `void`, if there is none. It is made through the
   * base class, since `FabricString` depends (through `FabricFunction`,
   * `FabricClass`, and `FabricObject`) on this module.
   */
  ['_model_get name']() {
    return (this.#name === null)
      ? null
      : /** @type {FabricString} */ (
        this._prot_newString(this.#name));
  }

  /** @returns {FabricInt} The model method `get sequence`: the number. */
  ['_model_get sequence']() {
    return new FabricInt(this.#sequence);
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'iota';

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
