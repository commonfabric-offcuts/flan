import { FabrivalArgumentError } from '@this/error';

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
      throw FabrivalArgumentError.mustBe('tag', 'FabricSymbol');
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

  /** @override */
  _impl_equals(other) {
    return this._prot_containerEquals(other);
  }

  /** @override */
  _impl_equalsShallow(other, pending) {
    return this.#tag.equals(other.tag)
      && this._prot_equalsOrDefer(this.#payload, other.payload, pending);
  }

  /** @returns {BaseFabricValue} The model accessor `.payload`: the payload. */
  get _model_payload() {
    return this.#payload;
  }

  /** @returns {FabricSymbol} The model accessor `.tag`: the tag. */
  get _model_tag() {
    return this.#tag;
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'instance';

  // A structural type: no primitive form.
  /** @override */
  static HAS_PRIMITIVE_FORM = false;

  /** @override */
  static IS_CONTAINER = true;

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
