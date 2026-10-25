import { BaseFabricValue } from '#x/data-model/BaseFabricValue';
import { FabricBytes } from '#x/data-model/FabricBytes';
import { FabricString } from '#x/data-model/FabricString';
import { FabrivalArgumentError } from '#x/error';


/**
 * A `FabricValue` of type `hash`: an algorithm tag paired with a non-empty
 * payload of bytes.
 */
export class FabricHash extends BaseFabricValue {
  /** @type {FabricString} The algorithm tag. */
  #tag;

  /** @type {FabricBytes} The payload. */
  #bytes;

  /**
   * Constructs an instance.
   *
   * @param {string|FabricString} tag The algorithm tag.
   * @param {FabricBytes} bytes The payload, which must be non-empty.
   */
  constructor(tag, bytes) {
    super();

    if (!(bytes instanceof FabricBytes)) {
      throw FabrivalArgumentError.mustBe('bytes', 'FabricBytes');
    } else if (bytes.length === 0) {
      throw FabrivalArgumentError.mustBeNonEmpty('bytes');
    }

    this.#tag   = FabricString.from(tag);
    this.#bytes = bytes;
  }

  /** @returns {FabricBytes} The payload. */
  get bytes() {
    return this.#bytes;
  }

  /** @returns {string} The algorithm tag. */
  get tag() {
    return this.#tag.value;
  }

  /** @override */
  _impl_equals(other) {
    return (this.tag === other.tag) && this.#bytes.equals(other.bytes);
  }

  /** @override */
  get _model_bytes() {
    return this.#bytes;
  }

  /** @override */
  get _model_tag() {
    return this.#tag;
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'hash';

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
