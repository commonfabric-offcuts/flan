import { BaseFabricValue } from '#x/data-model/BaseFabricValue';
import { FabricString } from '#x/data-model/FabricString';


/**
 * A `FabricValue` of type `instance`: a type tag paired with a payload, which
 * can be any value. The tag is kept as the full string, version included, so
 * `Donut@2` has the tag `"Donut@2"`.
 */
export class FabricInstance extends BaseFabricValue {
  /** @type {FabricString} The type tag. */
  #tag;

  /** @type {BaseFabricValue} The payload. */
  #payload;

  /**
   * Constructs an instance.
   *
   * @param {string|FabricString} tag The type tag.
   * @param {BaseFabricValue} payload The payload.
   */
  constructor(tag, payload) {
    super();

    this.#tag     = FabricString.from(tag);
    this.#payload = BaseFabricValue.mustBeValue(payload);
    Object.freeze(this);
  }

  /** @returns {BaseFabricValue} The payload. */
  get payload() {
    return this.#payload;
  }

  /** @returns {string} The type tag. */
  get tag() {
    return this.#tag.value;
  }

  /** @override */
  _impl_equals(other) {
    return (this.tag === other.tag) && this.#payload.equals(other.payload);
  }

  /** @override */
  get _model_payload() {
    return this.#payload;
  }

  /** @override */
  get _model_tag() {
    return this.#tag;
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'instance';

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
