import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { StringUtil } from '@this/util';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricInteger } from '#x/FabricInteger';

/**
 * A `FabricValue` of type `record`: an unordered collection of properties,
 * each a string key mapped to a `FabricValue`. Keys are always strings, so the
 * bracket form requires a string key. Iteration order (and output order) is
 * by key, in code point order.
 */
export class FabricRecord extends BaseFabricValue {
  /** @type {Map<string, BaseFabricValue>} The properties. */
  #properties;

  /** @type {ReadonlyArray<string>} The keys, sorted, frozen. */
  #sortedKeys;

  /** @type {number} The depth; see {@link BaseFabricValue#depth}. */
  #depth;

  /**
   * Constructs an instance. If a key appears more than once, the last
   * occurrence wins.
   *
   * @param {Array<Array<*>>} entries The `[key, value]` entries, each key a
   *   string and each value a `FabricValue`. (Any iterable works.)
   */
  constructor(entries) {
    super();

    const properties = new Map();
    let   innerDepth = 0;

    for (const [key, value] of entries) {
      if (typeof key !== 'string') {
        throw FabrivalArgumentError.mustBe('key', 'string');
      }

      properties.set(key, BaseFabricValue.mustBeValue(value));

      const depth = value.depth;

      if (depth > innerDepth) {
        innerDepth = depth;
      }
    }

    this.#depth      = BaseFabricValue.depthOver(innerDepth);
    this.#properties = properties;
    this.#sortedKeys =
      Object.freeze([...properties.keys()].sort(StringUtil.compareStrings));
  }

  /** @override */
  get depth() {
    return this.#depth;
  }

  /** @returns {number} The count of properties. */
  get size() {
    return this.#properties.size;
  }

  /** @returns {ReadonlyArray<string>} The keys in code point order, frozen. */
  get sortedKeys() {
    return this.#sortedKeys;
  }

  /**
   * Iterates over the properties, in key order.
   *
   * @yields {Array<*>} `[key, value]` pairs.
   */
  *entries() {
    for (const key of this.#sortedKeys) {
      yield [key, this.#properties.get(key)];
    }
  }

  /**
   * Gets the property with the given plain-string key, or `null` if there is
   * no such property.
   *
   * @param {string} key The key.
   * @returns {?BaseFabricValue} The property's value, or `null`.
   */
  getOrNull(key) {
    return this.#properties.get(key) ?? null;
  }

  /** @override */
  _impl_equals(other) {
    if (this.#sortedKeys.length !== other.sortedKeys.length) {
      return false;
    }

    for (const [key, value] of this.#properties) {
      const otherValue = other.getOrNull(key);

      if ((otherValue === null) || !value.nestedEquals(otherValue)) {
        return false;
      }
    }

    return true;
  }

  /** @returns {FabricInteger} The model accessor `.size`: the size. */
  get _model_size() {
    return FabricInteger.from(this.#properties.size);
  }

  /**
   * Gets the property with the given key.
   *
   * @param {BaseFabricValue} key The key, a string.
   * @returns {BaseFabricValue} The property's value.
   * @throws {FabrivalRuntimeError} Thrown if `key` is not a string or if there
   *   is no such property.
   */
  ['_model_[]'](key) {
    BaseFabricValue.mustBeValue(key);

    if (key.typeName !== 'string') {
      throw FabrivalRuntimeError.recordKeyNotString(key.typeName);
    }

    const result = this.getOrNull(key.value);

    if (result === null) {
      throw FabrivalRuntimeError.noSuchKey(key.value);
    }

    return result;
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'record';

  // A structural type: no primitive form.
  /** @override */
  static HAS_PRIMITIVE_FORM = false;

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
