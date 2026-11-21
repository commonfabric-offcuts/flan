import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricBlob } from '#x/FabricBlob';
import { FabricSymbol } from '#x/FabricSymbol';

/**
 * A `FabricValue` of type `hash`: an algorithm tag, a `symbol` whose string
 * names the algorithm, paired with a payload, a `blob`, which may be empty.
 */
export class FabricHash extends BaseFabricValue {
  /** @type {FabricSymbol} The algorithm tag. */
  #tag;

  /** @type {FabricBlob} The payload. */
  #blob;

  /**
   * Constructs an instance.
   *
   * @param {FabricSymbol} tag The algorithm tag.
   * @param {FabricBlob} blob The payload.
   */
  constructor(tag, blob) {
    super();

    if (!(tag instanceof FabricSymbol)) {
      throw FabrivalArgumentError.mustBe('tag', 'FabricSymbol');
    } else if (!(blob instanceof FabricBlob)) {
      throw FabrivalArgumentError.mustBe('blob', 'FabricBlob');
    }

    this.#tag  = tag;
    this.#blob = blob;
  }

  //
  // Instance members
  //

  /** @returns {FabricBlob} The payload. */
  get blob() {
    return this.#blob;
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
    return this.#tag.equals(other.tag) && this.#blob.equals(other.blob);
  }

  /**
   * Order by tag, and then by payload.
   *
   * @override
   */
  _impl_compare(other) {
    const { blob, tag } = /** @type {FabricHash} */ (other);

    return this.#tag.compare(tag) || this.#blob.compare(blob);
  }

  /**
   * @override
   * @param {BaseFabricValue} other The value to compare with, a `hash`.
   * @returns {boolean} `true` iff the two payloads are equal.
   * @throws {FabrivalRuntimeError} Thrown if the two algorithm tags differ.
   */
  _impl_equalsIntraType(other) {
    const { blob, tag } = /** @type {FabricHash} */ (other);

    if (!this.#tag.equals(tag)) {
      throw FabrivalRuntimeError.cannotCompareHashTags(
        this.#tag.string, tag.string);
    }

    return this.#blob.equals(blob);
  }

  /** @returns {FabricBlob} The model method `get blob`: the payload. */
  ['_model_get blob']() {
    return this.#blob;
  }

  /** @returns {FabricSymbol} The model method `get tag`: the tag. */
  ['_model_get tag']() {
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
