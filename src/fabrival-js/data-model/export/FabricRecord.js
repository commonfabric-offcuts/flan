import { FabrivalArgError, FabrivalRuntimeError } from '@this/error';
import { IdentifierUtil, StringUtil } from '@this/util';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { Coercion } from '#x/Coercion';
import { FabricArray } from '#x/FabricArray';
import { FabricBoolean } from '#x/FabricBoolean';
import { FabricFunction } from '#x/FabricFunction';
import { FabricInt } from '#x/FabricInt';
import { FabricSymbol } from '#x/FabricSymbol';

/** @typedef {import('#x/FabricString').FabricString} FabricString */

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
        throw FabrivalArgError.mustBe('key', 'string');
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
   * Makes a record of this one's properties with the given ones laid over
   * them: what the method `with` does, and the intrinsic `record()` (laid
   * over an empty record). The arguments are pairs, a key (a `symbol`, or a
   * `string` naming the same key) and its value; a later pair wins over an
   * earlier one of the same key, in the arguments as against this record.
   * Where the result is equal to this record (no arguments, or each key
   * already mapped to a value equal to the one given, by {@link #equals}), it
   * is this record, not a copy.
   *
   * @param {Array<BaseFabricValue>} args The arguments, key and value
   *   alternating.
   * @param {string} methodName The name of the method being called, for
   *   error messages.
   * @returns {FabricRecord} The record.
   * @throws {FabrivalRuntimeError} Thrown if there is an odd number of
   *   arguments, or if a key is neither a `symbol` nor a `string`.
   */
  withPairs(args, methodName) {
    // A program's values, so checked: what they are is not known by
    // construction.
    if ((args.length % 2) !== 0) {
      throw FabrivalRuntimeError.methodArgsUnpaired(
        methodName, args.length);
    }

    /** @type {Map<string, BaseFabricValue>} The pairs, the last of a key. */
    const pairs = new Map();

    for (let i = 0; i < args.length; i += 2) {
      const key  = args[i];
      const name = FabricRecord.keyNameElseNull(key);

      if (name === null) {
        throw FabrivalRuntimeError.methodArgType(
          methodName, i + 1, ['symbol', 'string'], key.typeName);
      }

      pairs.set(name, BaseFabricValue.mustBeValue(args[i + 1]));
    }

    let changes = false;

    for (const [name, value] of pairs) {
      const current = this.#properties.get(name);

      if ((current === undefined) || !current.equals(value)) {
        changes = true;
        break;
      }
    }

    return changes
      ? new FabricRecord([...this.#properties, ...pairs])
      : this;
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
    let key    = '';

    try {
      for (const entry of this.#properties) {
        key = entry[0];

        const otherValue = /** @type {BaseFabricValue} */ (
          that.#properties.get(key));

        if (!entry[1].equalsIntraType(otherValue)) {
          result = false;
        }
      }
    } catch (e) {
      throw FabrivalRuntimeError.inComparedPart(e, FabricRecord.#keyStep(key));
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
    let key    = '';

    try {
      for (const entry of this.#properties) {
        key = entry[0];

        const otherValue = /** @type {BaseFabricValue} */ (
          that.#properties.get(key));
        const one        = entry[1].compareIntraType(otherValue);

        // The first answer which is not "equal" is the records', `NaN`
        // (unordered) included.
        if (result === 0) {
          result = one;
        }
      }
    } catch (e) {
      throw FabrivalRuntimeError.inComparedPart(e, FabricRecord.#keyStep(key));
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

  /**
   * The method `op ?[]`, which a bracket form (`x[k]`) calls in a position
   * which accepts `void`: the property with the given key, or `void` if
   * there is none. The lookup of `op []`, with `void` in place of its error
   * for a missing key.
   *
   * @param {BaseFabricValue} key The key: a `symbol`, or a `string` naming
   *   the same key.
   * @returns {?BaseFabricValue} The property's value, or `null` for `void`.
   * @throws {FabrivalRuntimeError} Thrown if `key` is neither a `symbol` nor a
   *   `string`.
   */
  ['_model_op ?[]'](key) {
    const name = FabricRecord.keyNameElseNull(key);

    if (name === null) {
      throw FabrivalRuntimeError.recordKeyWrongType(key.typeName);
    }

    return this.getElseNull(name);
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

  /**
   * The method `op as`, a record's side of the coercion protocol (see
   * `Coercion.coerce()`): the record as an `array` of its properties, in key
   * order, each a record `{ key: <symbol>, value: <value> }`. Any other
   * target is no answer.
   *
   * @param {BaseFabricValue} type The target.
   * @returns {?FabricArray} The array, or `null` (`void`) for no answer.
   */
  ['_model_op as'](type) {
    if (!((type instanceof FabricSymbol) && (type.string === 'array'))) {
      return null;
    }

    const elements = [];

    for (const [key, value] of this.#properties) {
      elements.push(new FabricRecord([
        ['key', new FabricSymbol(key)], ['value', value]
      ]));
    }

    return new FabricArray(elements);
  }

  /**
   * The method `filter`: makes a record of the properties for which the
   * given function, called once for each property in key order (that of
   * {@link #keys}) with two arguments, the key (a `symbol`) and the value,
   * yields `true`; each kept property keeps its key. The function must yield
   * a `boolean`, anything else (`void` included) being an error. The
   * function is called as any call is (see `FabricFunction.call()`), and an
   * escape from it passes through. Where nothing is left out, the result is
   * this record, not a copy.
   *
   * @param {BaseFabricValue} fn The function.
   * @returns {FabricRecord} The record.
   * @throws {FabrivalRuntimeError} Thrown if `fn` is not a function, if a
   *   result is not a `boolean`, or by a call of it.
   */
  _model_filter(fn) {
    const func    = FabricFunction.mustBeFunctionArg('filter', 1, fn);
    const entries = [];
    let   changed = false;

    for (const [key, value] of this.#properties) {
      const result = func.call([new FabricSymbol(key), value]);

      if (FabricBoolean.valueOfFunctionResult('filter', result)) {
        entries.push([key, value]);
      } else {
        changed = true;
      }
    }

    // The entries are in key order already, so the constructor keeps them
    // as they are.
    return changed ? new FabricRecord(entries) : this;
  }

  /**
   * The method `forEach`: calls the given function once for each property,
   * in key order (that of {@link #keys}), with two arguments, the key (a
   * `symbol`) and the value. The function is called as any call is (see
   * `FabricFunction.call()`), so it must take two arguments, and an escape
   * from it (such as `break` or `return`) passes through. The result is
   * `void`.
   *
   * @param {BaseFabricValue} fn The function.
   * @returns {null} `null`, for `void`.
   * @throws {FabrivalRuntimeError} Thrown if `fn` is not a function, or by a
   *   call of it.
   */
  _model_forEach(fn) {
    const func = FabricFunction.mustBeFunctionArg('forEach', 1, fn);

    for (const [key, value] of this.#properties) {
      func.call([new FabricSymbol(key), value]);
    }

    return null;
  }

  /**
   * The method `keys`: this record's keys, in key order, as an array of
   * `symbol`s.
   *
   * @returns {FabricArray} The keys.
   */
  _model_keys() {
    const keys = [];

    for (const key of this.#properties.keys()) {
      keys.push(new FabricSymbol(key));
    }

    return new FabricArray(keys);
  }

  /**
   * The method `map`: makes a record of the results of calling the given
   * function once for each property, in key order (that of {@link #keys}),
   * with two arguments, the key (a `symbol`) and the value, each result the
   * value of its property's key. A result of `void` leaves the key out. The
   * function is called as any call is (see `FabricFunction.call()`), and an
   * escape from it passes through. Where every result is the very value it
   * was called with, the result is this record, not a copy.
   *
   * @param {BaseFabricValue} fn The function.
   * @returns {FabricRecord} The record.
   * @throws {FabrivalRuntimeError} Thrown if `fn` is not a function, or by a
   *   call of it.
   */
  _model_map(fn) {
    const func    = FabricFunction.mustBeFunctionArg('map', 1, fn);
    const entries = [];
    let   changed = false;

    for (const [key, value] of this.#properties) {
      const result = func.call([new FabricSymbol(key), value]);

      if (result === null) {
        changed = true;
      } else {
        entries.push([key, result]);
        changed ||= (result !== value);
      }
    }

    // The entries are in key order already, so the constructor keeps them
    // as they are.
    return changed ? new FabricRecord(entries) : this;
  }

  /**
   * The method `overlay`: makes a record of this one's properties with each
   * argument's laid over them, in order, so that a later record's property
   * wins over an earlier one's of the same key. It takes any number of
   * arguments, none included (see `BaseFabricValue._prot_variadic()`), each
   * a `record`, or a value which converts to one by the coercion protocol
   * (`Coercion.spreadRecordOf()`), as a record spread's value does: so a
   * record literal's spread of an array of `{ key, value }` pairs lays its
   * pairs over. Where the result is equal to one of the records given (when
   * every other one is empty), it is that record, not a copy.
   *
   * @param {...BaseFabricValue} records The records to lay over this one, or
   *   values which convert to records.
   * @returns {FabricRecord} The record.
   * @throws {FabrivalRuntimeError} Thrown if an argument is not a `record`
   *   and does not convert to one (the conversion's error, located at the
   *   argument).
   */
  _model_overlay(...records) {
    // A program's values, so checked: what they are is not known by
    // construction.
    let count = (this.size === 0) ? 0 : 1;

    /** @type {?FabricRecord} The one non-empty record so far, if just one. */
    let nonEmpty = (count === 0) ? null : this;

    /** @type {Array<FabricRecord>} The arguments, each as a record. */
    const pieces = [];

    for (let i = 0; i < records.length; i++) {
      const record = FabricRecord.#spreadArg(records[i], 'overlay', i + 1);

      if (record.size !== 0) {
        nonEmpty = record;
        count++;
      }

      pieces.push(record);
    }

    if (count === 0) {
      return this;
    } else if (count === 1) {
      // Every other record is empty: the result is the one which is not.
      return /** @type {FabricRecord} */ (nonEmpty);
    }

    const entries = [...this.#properties];

    for (const record of pieces) {
      entries.push(...record.#properties);
    }

    return new FabricRecord(entries);
  }

  /**
   * The method `with`: makes a record of this one's properties with the
   * given ones laid over them, the arguments being pairs of a key and its
   * value (see {@link #withPairs}). Exactly one argument, a key alone, is
   * that key with no value, which lays nothing: the result is this record.
   *
   * @param {...BaseFabricValue} args The arguments, key and value
   *   alternating, or one key.
   * @returns {FabricRecord} The record.
   * @throws {FabrivalRuntimeError} Thrown as {@link #withPairs} is, or if one
   *   argument is neither a `symbol` nor a `string`.
   */
  _model_with(...args) {
    if (args.length === 1) {
      // A key alone, with no value: that key is left as it is. Its type is
      // checked all the same.
      const [key] = args;

      if (FabricRecord.keyNameElseNull(key) === null) {
        throw FabrivalRuntimeError.methodArgType(
          'with', 1, ['symbol', 'string'], key.typeName);
      }

      return this;
    } else if ((args.length % 2) !== 0) {
      throw FabrivalRuntimeError.methodArgsUnpaired(
        'with', args.length, true);
    }

    return this.withPairs(args, 'with');
  }

  /**
   * The method `without`: makes a record of this one's properties but those
   * of the given keys (each a `symbol`, or a `string` naming the same key).
   * A key which this record lacks is no matter. It takes any number of
   * arguments, none included (see `BaseFabricValue._prot_variadic()`). Where
   * no key given is one of this record's, the result is this record itself,
   * not a copy.
   *
   * @param {...BaseFabricValue} keys The keys to leave out.
   * @returns {FabricRecord} The record.
   * @throws {FabrivalRuntimeError} Thrown if a key is neither a `symbol` nor
   *   a `string`.
   */
  _model_without(...keys) {
    // A program's values, so checked: what they are is not known by
    // construction.
    const names = new Set();

    for (let i = 0; i < keys.length; i++) {
      const key  = keys[i];
      const name = FabricRecord.keyNameElseNull(key);

      if (name === null) {
        throw FabrivalRuntimeError.methodArgType(
          'without', i + 1, ['symbol', 'string'], key.typeName);
      } else if (this.#properties.has(name)) {
        names.add(name);
      }
    }

    if (names.size === 0) {
      return this;
    }

    const entries = [];

    for (const entry of this.#properties) {
      if (!names.has(entry[0])) {
        entries.push(entry);
      }
    }

    return new FabricRecord(entries);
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
   * Gets a method's argument which takes a record spread's value as a record:
   * a record itself, and anything else converted to one by the coercion
   * protocol (`Coercion.spreadRecordOf()`), a failure being located at the
   * argument.
   *
   * @param {BaseFabricValue} arg The argument.
   * @param {string} name The method's name, for an error.
   * @param {number} index The argument's index, counting from `1`.
   * @returns {FabricRecord} The record.
   * @throws {FabrivalRuntimeError} Thrown if the argument is not a record and
   *   does not convert to one.
   */
  static #spreadArg(arg, name, index) {
    if (arg instanceof FabricRecord) {
      return arg;
    }

    try {
      return /** @type {FabricRecord} */ (Coercion.spreadRecordOf(arg));
    } catch (e) {
      throw FabrivalRuntimeError.atArg(e, name, index);
    }
  }

  /**
   * Gets the step of a comparison mismatch's path (see
   * `FabrivalRuntimeError.inComparedPart()`) for the property of a key: the
   * key as a Flan bracket form, `[@<name>]` for a name which is an
   * identifier, and `[@"<name>"]` with the string escapes otherwise.
   *
   * @param {string} name The key's name.
   * @returns {string} The step.
   */
  static #keyStep(name) {
    if (IdentifierUtil.isIdentifier(name)) {
      return `[@${name}]`;
    }

    let quoted = '';

    for (const ch of name) {
      const code = /** @type {number} */ (ch.codePointAt(0));

      if ((ch === '"') || (ch === '\\')) {
        quoted += `\\${ch}`;
      } else if ((code < 0x20) || (code === 0x7f)
          || ((code >= 0xd800) && (code <= 0xdfff))) {
        quoted += `\\u{${code.toString(16)}}`;
      } else {
        quoted += ch;
      }
    }

    return `[@"${quoted}"]`;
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
    this._prot_variadic('overlay');
    this._prot_variadic('with');
    this._prot_variadic('without');
    Object.freeze(this);
  }
}
