import { BaseFabricValue } from '#x/data-model/BaseFabricValue';
import { FabricInteger } from '#x/data-model/FabricInteger';
import { FabricAccessError } from '#x/error';
import { StringUtil } from '#x/util';


/**
 * A `FabricValue` of type `record`: an unordered collection of properties,
 * each a string key mapped to a `FabricValue`. Keys are always strings, so the
 * bracket form requires a string key. Iteration order (and output order) is
 * by key, in code point order.
 */
export class FabricRecord extends BaseFabricValue {
  /** @type {Map<string, BaseFabricValue>} The properties. */
  #properties;

  /** @type {Array<string>} The keys, sorted, frozen. */
  #sortedKeys;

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

    for (const [key, value] of entries) {
      if (typeof key !== 'string') {
        throw new TypeError('Record key must be a string.');
      }

      properties.set(key, BaseFabricValue.mustBeValue(value));
    }

    this.#properties = properties;
    this.#sortedKeys = Object.freeze([...properties.keys()].sort(StringUtil.compareStrings));
    Object.freeze(this);
  }

  /** @returns {number} The count of properties. */
  get size() {
    return this.#properties.size;
  }

  /** @returns {Array<string>} The keys in code point order; a frozen array. */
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

      if ((otherValue === null) || !value.equals(otherValue)) {
        return false;
      }
    }

    return true;
  }

  /** @override */
  get _model_size() {
    return FabricInteger.from(this.#properties.size);
  }

  /**
   * Gets the property with the given key.
   *
   * @param {BaseFabricValue} key The key, a string.
   * @returns {BaseFabricValue} The property's value.
   * @throws {FabricAccessError} Thrown if `key` is not a string or if there
   *   is no such property.
   */
  _model_get(key) {
    BaseFabricValue.mustBeValue(key);

    if (key.typeName !== 'string') {
      throw new FabricAccessError(`Record keys are strings; got a key of type \`${key.typeName}\`.`);
    }

    const result = this.getOrNull(key.value);

    if (result === null) {
      throw new FabricAccessError(`No such key: ${JSON.stringify(key.value)}.`);
    }

    return result;
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'record';

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
