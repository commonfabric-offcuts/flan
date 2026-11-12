import { FabrivalArgumentError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricBytes } from '#x/FabricBytes';
import { FabricSymbol } from '#x/FabricSymbol';

/**
 * A `FabricValue` of type `hash`: an algorithm tag, a `symbol` whose string
 * names the algorithm, paired with a non-empty payload of bytes.
 */
export class FabricHash extends BaseFabricValue {
  /** @type {FabricSymbol} The algorithm tag. */
  #tag;

  /** @type {FabricBytes} The payload. */
  #bytes;

  /**
   * Constructs an instance.
   *
   * @param {FabricSymbol} tag The algorithm tag.
   * @param {FabricBytes} bytes The payload, which must be non-empty.
   */
  constructor(tag, bytes) {
    super();

    if (!(tag instanceof FabricSymbol)) {
      throw FabrivalArgumentError.mustBe('tag', 'FabricSymbol');
    } else if (!(bytes instanceof FabricBytes)) {
      throw FabrivalArgumentError.mustBe('bytes', 'FabricBytes');
    } else if (bytes.length === 0) {
      throw FabrivalArgumentError.mustBeNonEmpty('bytes');
    }

    this.#tag   = tag;
    this.#bytes = bytes;
  }

  //
  // Instance members
  //

  /** @returns {FabricBytes} The payload. */
  get bytes() {
    return this.#bytes;
  }

  /**
   * @returns {FabricSymbol} The algorithm tag. Its text, the symbol's
   * `string`, is the algorithm's name.
   */
  get tag() {
    return this.#tag;
  }

  /** @override */
  _impl_equals(other) {
    return this.#tag.equals(other.tag) && this.#bytes.equals(other.bytes);
  }

  /** @returns {FabricBytes} The model accessor `.bytes`: the bytes. */
  get _model_bytes() {
    return this.#bytes;
  }

  /** @returns {FabricSymbol} The model accessor `.tag`: the tag. */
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
