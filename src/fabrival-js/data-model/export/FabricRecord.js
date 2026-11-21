import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { StringUtil } from '@this/util';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricInt } from '#x/FabricInt';

/**
 * A `FabricValue` of type `record`: an unordered collection of properties,
 * each a string key mapped to a `FabricValue`. Keys are always strings, so the
 * bracket form requires a string key. Iteration order (and output order) is
 * by key, in code point order.
 *
 * The properties are stored in a `Map`, inserted in key order. A `Map`
 * iterates in the order of insertion, as ECMAScript specifies, so iterating
 * it visits the properties in key order, and no list of the keys is kept
 * beside it. No instance's `Map` is changed after construction, and every
 * empty record has the same one.
 */
export class FabricRecord extends BaseFabricValue {
  /**
   * @type {Map<string, BaseFabricValue>} The properties, inserted in key
   * order. Never changed.
   */
  #properties;

  /**
   * Constructs an instance. If a key appears more than once, the last
   * occurrence wins.
   *
   * @param {Iterable<Array<*>>} entries The `[key, value]` entries, each key
   *   a string and each value a `FabricValue`.
   */
  constructor(entries) {
    super();

    const list   = Array.isArray(entries) ? entries : [...entries];
    const count  = list.length;
    let   sorted = true;

    if (count === 0) {
      this.#properties = FabricRecord.#EMPTY;
      return;
    }

    for (let i = 0; i < count; i++) {
      const key = list[i][0];

      if (typeof key !== 'string') {
        throw FabrivalArgumentError.mustBe('key', 'string');
      }

      if (sorted && (i !== 0)
          && (StringUtil.compareStrings(list[i - 1][0], key) >= 0)) {
        sorted = false;
      }
    }

    // A stable sort, so that the entries of one key stay in the order given,
    // next to each other, and the last one's value is the one the map keeps.
    const inOrder = sorted
      ? list
      : [...list].sort((a, b) => StringUtil.compareStrings(a[0], b[0]));
    const properties = new Map();

    for (const [key, value] of inOrder) {
      properties.set(key, BaseFabricValue.mustBeValue(value));
    }

    this.#properties = properties;
  }

  //
  // Instance members
  //

  /** @returns {number} The count of properties. */
  get size() {
    return this.#properties.size;
  }

  /**
   * Iterates over the properties, in key order.
   *
   * @returns {IterableIterator<[string, BaseFabricValue]>} Iterator of `[key,
   *   value]` pairs.
   */
  entries() {
    return this.#properties.entries();
  }

  /**
   * Gets the property with the given plain-string key, or `null` if there is
   * no such property.
   *
   * @param {string} key The key.
   * @returns {?BaseFabricValue} The property's value, or `null`.
   */
  getElseNull(key) {
    return this.#properties.get(key) ?? null;
  }

  /**
   * Iterates over the keys, in key order.
   *
   * @returns {IterableIterator<string>} Iterator of the keys.
   */
  keys() {
    return this.#properties.keys();
  }

  /**
   * Iterates over the values, in key order.
   *
   * @returns {IterableIterator<BaseFabricValue>} Iterator of the values.
   */
  values() {
    return this.#properties.values();
  }

  /**
   * @override
   * @param {BaseFabricValue} other_unused The value to compare with.
   * @returns {never} Never returns.
   * @throws {FabrivalRuntimeError} Always: this type has no intra-type rule.
   */
  _impl_equalsIntraType(other_unused) {
    throw FabrivalRuntimeError.cannotCompareWithinType(this.typeName);
  }

  /** @override */
  _impl_equals(other) {
    const mine   = this.#properties;
    const theirs = /** @type {FabricRecord} */ (other).#properties;

    if (mine.size !== theirs.size) {
      return false;
    }

    // Both are in key order, so equal records have equal keys in step.
    const others = theirs.entries();

    for (const [key, value] of mine) {
      const [otherKey, otherValue] =
        /** @type {[string, BaseFabricValue]} */ (others.next().value);

      if ((key !== otherKey) || !value.equals(otherValue)) {
        return false;
      }
    }

    return true;
  }

  /**
   * Order as the two sequences of properties in key order: the first pair of
   * properties that differ decides, by their keys if those differ and
   * otherwise by their values, and a record whose properties begin another's
   * is before it.
   *
   * @override
   */
  _impl_compare(other) {
    const mine   = this.#properties;
    const theirs = /** @type {FabricRecord} */ (other).#properties;
    const others = theirs.entries();

    for (const [key, value] of mine) {
      const next = others.next();

      if (next.done) {
        return 1;
      }

      const [otherKey, otherValue] =
        /** @type {[string, BaseFabricValue]} */ (next.value);
      const result = StringUtil.compareStrings(key, otherKey)
        || value.compare(otherValue);

      if (result !== 0) {
        return result;
      }
    }

    return mine.size - theirs.size;
  }

  /** @returns {FabricInt} The model method `get size`: the size. */
  ['_model_get size']() {
    return FabricInt.from(this.#properties.size);
  }

  /**
   * Gets the property with the given key.
   *
   * @param {BaseFabricValue} key The key, a string.
   * @returns {BaseFabricValue} The property's value.
   * @throws {FabrivalRuntimeError} Thrown if `key` is not a string or if there
   *   is no such property.
   */
  ['_model_op []'](key) {
    BaseFabricValue.mustBeValue(key);

    if (key.typeName !== 'string') {
      throw FabrivalRuntimeError.recordKeyNotString(key.typeName);
    }

    const result = this.getElseNull(key.value);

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

  /** @override */
  static IS_CONTAINER = true;

  /**
   * @type {Map<string, BaseFabricValue>} The properties of every empty
   * record, shared. Never changed.
   */
  static #EMPTY = new Map();

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
