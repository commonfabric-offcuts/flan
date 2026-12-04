import { FabrivalArgError, FabrivalRuntimeError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricSymbol } from '#x/FabricSymbol';

/**
 * A `FabricValue` of type `instance`: a type tag paired with a payload, which
 * can be any value. The tag is a `symbol` whose string is the full tag,
 * version included, so `Donut@2` has the tag `@Donut@2`.
 */
export class FabricInstance extends BaseFabricValue {
  /** @type {FabricSymbol} The type tag. */
  #tag;

  /** @type {BaseFabricValue} The payload. */
  #payload;

  /**
   * Constructs an instance.
   *
   * @param {FabricSymbol} tag The type tag.
   * @param {BaseFabricValue} payload The payload.
   */
  constructor(tag, payload) {
    super();

    if (!(tag instanceof FabricSymbol)) {
      throw FabrivalArgError.mustBe('tag', 'FabricSymbol');
    }

    this.#tag     = tag;
    this.#payload = BaseFabricValue.mustBeValue(payload);
  }

  //
  // Instance members
  //

  /** @returns {BaseFabricValue} The payload. */
  get payload() {
    return this.#payload;
  }

  /**
   * @returns {FabricSymbol} The type tag. Its text is the symbol's
   * `string`.
   */
  get tag() {
    return this.#tag;
  }

  /**
   * As the two payloads are equal by the intra-type rule. The tag is the
   * instance's shape: two of different tags are an error.
   *
   * @override
   */
  _impl_equalsIntraType(other) {
    const { payload, tag } = /** @type {FabricInstance} */ (other);

    if (!this.#tag.equals(tag)) {
      throw FabrivalRuntimeError.cannotCompareTags(
        this.#tag.string, tag.string);
    }

    try {
      return this.#payload.equalsIntraType(payload);
    } catch (e) {
      throw FabrivalRuntimeError.inComparedPart(e, '.payload');
    }
  }

  /**
   * As the two payloads are ordered by the intra-type rule, with the error
   * of {@link #_impl_equalsIntraType}.
   *
   * @override
   */
  _impl_compareIntraType(other) {
    const { payload, tag } = /** @type {FabricInstance} */ (other);

    if (!this.#tag.equals(tag)) {
      throw FabrivalRuntimeError.cannotCompareTags(
        this.#tag.string, tag.string);
    }

    try {
      return this.#payload.compareIntraType(payload);
    } catch (e) {
      throw FabrivalRuntimeError.inComparedPart(e, '.payload');
    }
  }

  /** @override */
  _impl_equals(other) {
    return this.#tag.equals(other.tag) && this.#payload.equals(other.payload);
  }

  /**
   * Order by tag, and then by payload.
   *
   * @override
   */
  _impl_compare(other) {
    const { payload, tag } = /** @type {FabricInstance} */ (other);

    return this.#tag.compare(tag) || this.#payload.compare(payload);
  }

  /** @returns {BaseFabricValue} The model method `get payload`: the payload. */
  ['_model_get payload']() {
    return this.#payload;
  }

  /** @returns {FabricSymbol} The model method `get tag`: the tag. */
  ['_model_get tag']() {
    return this.#tag;
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'instance';

  /** @override */
  static IS_CONTAINER = true;

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
