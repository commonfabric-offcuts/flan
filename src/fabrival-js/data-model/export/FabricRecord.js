import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { StringUtil } from '@this/util';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricInt } from '#x/FabricInt';

/** @typedef {import('#x/FabricString').FabricString} FabricString */
/** @typedef {import('#x/FabricSymbol').FabricSymbol} FabricSymbol */

/**
 * A `FabricValue` of type `record`: an unordered collection of properties,
 * each a key mapped to a `FabricValue`. A key is a `symbol`, which is the
 * same as saying that it is a string, its name: a symbol's identity is its
 * name. So the properties are kept, and this class's JS API takes and gives
 * keys, as plain JS strings, the keys' names, while the model method
 * `op []` takes a key as a `symbol` (or, for familiarity, a `string` of the
 * same name). Iteration order (and output order) is by key name, in code
 * point order.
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
   * Equal by the intra-type rule if the two values at every key are, by
   * their own comparison. The key set is the record's shape: two of
   * different key sets are an error, as are two with values of different
   * shapes at a key, so every value is visited, whatever an earlier one's
   * answer.
   *
   * @override
   */
  _impl_equalsIntraType(other) {
    const that = /** @type {FabricRecord} */ (other);

    FabricRecord.#mustHaveSameKeys(this, that);

    let result = true;

    for (const [key, value] of this.#properties) {
      const otherValue = /** @type {BaseFabricValue} */ (
        that.#properties.get(key));

      if (!value.equalsIntraType(otherValue)) {
        result = false;
      }
    }

    return result;
  }

  /**
   * Value by value in key order, by the intra-type rule: the first key at
   * which the two values are not equal decides, as those two compare, so
   * that the records are unordered if those two values are. The shape, and
   * the visiting of every value, are as in {@link #_impl_equalsIntraType}.
   *
   * @override
   */
  _impl_compareIntraType(other) {
    const that = /** @type {FabricRecord} */ (other);

    FabricRecord.#mustHaveSameKeys(this, that);

    let result = 0;

    for (const [key, value] of this.#properties) {
      const otherValue = /** @type {BaseFabricValue} */ (
        that.#properties.get(key));
      const one        = value.compareIntraType(otherValue);

      // The first answer which is not "equal" is the records', `NaN`
      // (unordered) included.
      if (result === 0) {
        result = one;
      }
    }

    return result;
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
   * @param {BaseFabricValue} key The key: a `symbol`, or a `string` naming
   *   the same key.
   * @returns {BaseFabricValue} The property's value.
   * @throws {FabrivalRuntimeError} Thrown if `key` is neither a `symbol` nor a
   *   `string`, or if there is no such property.
   */
  ['_model_op []'](key) {
    const name = FabricRecord.keyNameElseNull(key);

    if (name === null) {
      throw FabrivalRuntimeError.recordKeyWrongType(key.typeName);
    }

    const result = this.getElseNull(name);

    if (result === null) {
      throw FabrivalRuntimeError.noSuchKey(name);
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

  /**
   * Gets the name of the record key that a value gives: a `symbol`'s string,
   * or a `string`'s content, which names the same key (accepted for
   * familiarity); or `null` for a value of any other type.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {?string} The key's name, or `null` if `value` gives no key.
   */
  static keyNameElseNull(value) {
    BaseFabricValue.mustBeValue(value);

    switch (value.typeName) {
      case 'symbol': {
        return /** @type {FabricSymbol} */ (value).string;
      }

      case 'string': {
        return /** @type {FabricString} */ (value).value;
      }

      default: {
        return null;
      }
    }
  }

  /**
   * Checks that two records have the same key set, which is their shape for
   * the intra-type comparisons. Both are in key order, so records of one key
   * set have equal keys in step, and at the first step where they do not,
   * the lesser key (or the only one, if one record has run out) is one the
   * other record lacks.
   *
   * @param {FabricRecord} one A record.
   * @param {FabricRecord} two Another.
   * @throws {FabrivalRuntimeError} Thrown if the key sets differ, naming the
   *   first key in key order which only one of the two has.
   */
  static #mustHaveSameKeys(one, two) {
    const myKeys    = one.#properties.keys();
    const theirKeys = two.#properties.keys();

    for (;;) {
      const mine   = myKeys.next();
      const theirs = theirKeys.next();

      if (mine.done && theirs.done) {
        return;
      } else if (mine.value !== theirs.value) {
        const takeTheirs = mine.done
          || (!theirs.done
            && (StringUtil.compareStrings(theirs.value, mine.value) < 0));

        throw FabrivalRuntimeError.cannotCompareKeySets(
          /** @type {string} */ (takeTheirs ? theirs.value : mine.value));
      }
    }
  }

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
