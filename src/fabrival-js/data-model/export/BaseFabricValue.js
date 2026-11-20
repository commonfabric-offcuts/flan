import { FabrivalArgumentError, FabrivalInternalError, FabrivalRuntimeError } from '@this/error';

/**
 * @typedef {new (...args: any[]) => BaseFabricValue} ValueClass A concrete
 * value class: any class whose instances are `FabricValue`s.
 */


/**
 * Abstract base class for all `FabricValue`s. Every one of the types of the
 * manual's data model is a concrete subclass, and so is each type of
 * identity-bearing object of the manual's runtime chapter (`iota` and
 * `object`), which is a value and is not data; nothing else is a
 * `FabricValue`. (A hole in an array is not a value; it is an index with
 * none.)
 *
 * Each value has members in two namespaces:
 *
 * * The **model protocol** is the type's table of Flan's methods, as the
 *   manual defines them: for each method the type has, a member named
 *   `_model_` and then the method's name, which is a JS method. A method's
 *   name is any text, so most of these members have computed names: the
 *   method `get length`, which the getter call `.length` calls, is the member
 *   `['_model_get length']()`; the method `op []`, which the bracket form
 *   calls, is `['_model_op []'](key)`; and the method `hash` is
 *   `_model_hash(algorithm)`. Every one of them takes `FabricValue`s and
 *   yields a `FabricValue`, or `null` when the method produces no value.
 *   There is deliberately no other list of the names
 *   anywhere: the language runtime finds a method by looking the like-named
 *   member up on the value, so each class's definitions _are_ the table of
 *   the methods its type has, a subclass's with its superclass's, and a
 *   method whose member a value lacks is a runtime error. A member declares
 *   exactly the parameters Flan's method takes (no rest parameters), since
 *   the runtime takes the method's arity from the function's own `length`; a
 *   method with optional arguments declares each with a default of `null`
 *   and says how many there are with `_prot_optionalArguments()`. The one
 *   exception is the method `op ()` (the
 *   member `['_model_op ()']()`, which a call calls), which takes its
 *   arguments as rest parameters and checks their count itself, since how
 *   many a call takes is a matter of the value called. This base class
 *   defines only `['_model_get type']()`, `_model_hash()`, and
 *   `['_model_op :==:']()`, the methods every value has. The runtime is the
 *   one reader of these members on a value other than `this`, which the
 *   linter checks.
 * * The **implementation API** is everything else: `typeName`, `equals()`, and
 *   each class's plain-named getters and methods, which are free to return
 *   host-language values (a JS `number` for an array's `length`, a JS
 *   `string` for a symbol's `string`, and so on).
 *
 * Every instance is frozen, and every subclass has a static `TYPE_NAME` and
 * registers itself with this class (via `_prot_register()`) in its static
 * block, so that the values of `get type` can be constructed without this
 * module having to import any subclass.
 */
export class BaseFabricValue {
  /**
   * Constructs an instance. Only subclasses may be instantiated. This
   * constructor freezes the instance, so subclasses need not do it; a
   * subclass still sets its own private fields after `super()`, since
   * freezing does not affect them.
   */
  constructor() {
    if (new.target === BaseFabricValue) {
      throw FabrivalArgumentError.abstractClass('BaseFabricValue');
    }

    Object.freeze(this);
  }

  //
  // Subclass contract
  //

  /**
   * Subclass-specific equality check, called only when `other` is already
   * known to be of the same type as this value. A container (see
   * {@link #IS_CONTAINER}) implements it as {@link #_prot_containerEquals}.
   *
   * @abstract
   * @param {BaseFabricValue} other_unused The other value.
   * @returns {boolean} `true` iff the two are equal.
   */
  _impl_equals(other_unused) {
    throw FabrivalInternalError.abstractMethod('_impl_equals');
  }

  /**
   * Subclass-specific equality check for a container (an array, a record, or
   * an instance; see {@link #IS_CONTAINER}), called only when `other` is
   * already known to be of the same type: compares this value's own contents
   * with the other's, one level down, comparing each pair of values it holds
   * with {@link #_prot_equalsOrDefer}, which puts off a pair of containers by
   * pushing it onto `pending`, for {@link #_prot_containerEquals} to compare
   * later.
   *
   * @abstract
   * @param {BaseFabricValue} other_unused The other value.
   * @param {Array<BaseFabricValue>} pending_unused The pairs of containers
   *   still to compare, flat (`[a1, b1, a2, b2, ...]`), to push onto.
   * @returns {boolean} `false` if a difference was found at this level, and
   *   otherwise `true`, with the deferred pairs still to compare.
   */
  _impl_equalsShallow(other_unused, pending_unused) {
    throw FabrivalInternalError.abstractMethod('_impl_equalsShallow');
  }

  //
  // Instance members
  //

  /**
   * @returns {string} The name of this value's type, as a plain JS string, one
   * of {@link BaseFabricValue.typeNames}.
   */
  get typeName() {
    return this.constructor.TYPE_NAME;
  }

  /**
   * Indicates whether this value is structurally equal to another. Values of
   * different types are never equal. Floats compare with `Object.is()`
   * semantics (`nan` equals `nan`, and `-0.` does not equal `0.`), matching
   * their written forms. Values of any depth compare: we compare the
   * containers (arrays, records, and instances) in a loop over a stack of the
   * pairs still to compare, so the depth is bounded by memory, not by the
   * engine's call stack.
   *
   * @param {BaseFabricValue} other The value to compare with.
   * @returns {boolean} `true` iff the two are equal.
   */
  equals(other) {
    BaseFabricValue.mustBeValue(other);
    return (other === this)
      || ((other.typeName === this.typeName) && this._impl_equals(other));
  }

  /**
   * Hashes this value with the named algorithm. This is the implementation
   * API behind `.hash()`, which takes the name as a plain JS string, the key
   * the algorithms are registered under.
   *
   * @param {string} name The algorithm name, one of the registered ones,
   *   {@link BaseFabricValue.HASH_ALGORITHMS}.
   * @returns {BaseFabricValue} The hash, a `hash` value whose tag is the
   *   symbol of `name`.
   * @throws {FabrivalRuntimeError} Thrown if `name` names no registered
   *   algorithm.
   */
  hash(name) {
    if (typeof name !== 'string') {
      throw FabrivalArgumentError.mustBe('name', 'string');
    }

    const hasher = BaseFabricValue.#hashers.get(name);

    if (hasher === undefined) {
      throw FabrivalRuntimeError.unknownHashAlgorithm(name);
    }

    return hasher.hash(this);
  }

  /**
   * @returns {BaseFabricValue} The model method `get type`: this value's
   * type name, as a `FabricValue` of type `symbol` (`@int`), one per type.
   */
  ['_model_get type']() {
    return BaseFabricValue.#typeValueFor(this.typeName);
  }

  /**
   * Applies the model method `hash`: the argument must be a symbol whose
   * string names one of the hash algorithms Flan defines, and the
   * result is this value's hash under that algorithm, a `hash` value tagged
   * with that symbol. The algorithms are the classes registered through
   * `registerHashAlgorithm()`, which `Fabrival.init()` calls for Flan's
   * `fid1` (`Fid1`), so that this class need not import them.
   *
   * @param {BaseFabricValue} algorithm The algorithm, a symbol value.
   * @returns {BaseFabricValue} The hash.
   * @throws {FabrivalRuntimeError} Thrown if the argument is not a symbol, or
   *   names no algorithm.
   */
  _model_hash(algorithm) {
    BaseFabricValue.mustBeValue(algorithm);

    if (algorithm.typeName !== 'symbol') {
      throw FabrivalRuntimeError.methodArgumentType(
        'hash', 1, 'symbol', algorithm.typeName);
    }

    return this.hash(algorithm.string);
  }

  /**
   * Applies the model method `op :==:`: whether this value and the argument
   * are equal, which is what {@link #equals} says of them. A value of
   * another type is not equal to this one. The built-in function `op :==:`
   * calls this once it has found its two arguments to be of one type.
   *
   * @param {BaseFabricValue} other The value to compare with.
   * @returns {BaseFabricValue} A `boolean` value: `true` iff the two are
   *   equal.
   */
  ['_model_op :==:'](other) {
    return BaseFabricValue.#booleanValueFor(this.equals(other));
  }

  /**
   * Compares a pair of values held by two containers, for a container's
   * {@link #_impl_equalsShallow}: pushes a pair of containers of the same
   * type onto `pending`, for {@link #_prot_containerEquals} to compare later,
   * and compares any other pair here.
   *
   * @param {BaseFabricValue} a The one value.
   * @param {BaseFabricValue} b The other value.
   * @param {Array<BaseFabricValue>} pending The pairs of containers still to
   *   compare.
   * @returns {boolean} `false` if the two are found to differ, and otherwise
   *   `true` (including when they are put off).
   */
  _prot_equalsOrDefer(a, b, pending) {
    if (a === b) {
      return true;
    }

    const typeName = a.typeName;

    if (typeName !== b.typeName) {
      return false;
    } else if (BaseFabricValue.#containerTypeNames.has(typeName)) {
      pending.push(a, b);
      return true;
    }

    return a.#equalsWhole(b);
  }

  /**
   * Compares this container with another of the same type, for a container's
   * {@link #_impl_equals}: their own contents first, and then each pair of
   * containers found inside them, from a stack, until a difference or the
   * end, so that values of any depth compare without recursion.
   *
   * @param {BaseFabricValue} other The other container.
   * @returns {boolean} `true` iff the two are equal.
   */
  _prot_containerEquals(other) {
    /** @type {Array<BaseFabricValue>} */
    const pending = [];

    if (!this._impl_equalsShallow(other, pending)) {
      return false;
    }

    while (pending.length !== 0) {
      const b = /** @type {BaseFabricValue} */ (pending.pop());
      const a = /** @type {BaseFabricValue} */ (pending.pop());

      if (!a.#equalsShallow(b, pending)) {
        return false;
      }
    }

    return true;
  }

  /**
   * Converts a bracket-form key to a JS array index, for the indexable types
   * (array, bytes, string), or throws the appropriate runtime error.
   *
   * @param {BaseFabricValue} key The key.
   * @param {number} length The length of the thing being indexed.
   * @returns {number} The index, in `0 <= index < length`.
   * @throws {FabrivalRuntimeError} Thrown if `key` is not an `int` or is out
   *   of range (including negative).
   */
  _prot_indexFromKey(key, length) {
    BaseFabricValue.mustBeValue(key);

    if (key.typeName !== 'int') {
      throw FabrivalRuntimeError.indexNotInt(key.typeName);
    }

    const index = key.value;

    if ((index < 0n) || (index >= BigInt(length))) {
      throw FabrivalRuntimeError.indexOutOfRange(index, length);
    }

    return Number(index);
  }

  /**
   * Compares this container's own contents with another's, of the same type,
   * for {@link #_prot_containerEquals}: its {@link #_impl_equalsShallow}.
   *
   * @param {BaseFabricValue} other The other container.
   * @param {Array<BaseFabricValue>} pending The pairs of containers still to
   *   compare.
   * @returns {boolean} `false` if a difference was found at this level.
   */
  #equalsShallow(other, pending) {
    return this._impl_equalsShallow(other, pending);
  }

  /**
   * Compares this value, which is not a container, with another of the same
   * type, for {@link #_prot_equalsOrDefer}: its {@link #_impl_equals}.
   *
   * @param {BaseFabricValue} other The other value.
   * @returns {boolean} `true` iff the two are equal.
   */
  #equalsWhole(other) {
    return this._impl_equals(other);
  }

  //
  // Static members
  //

  /**
   * @type {boolean} Whether this class's values are containers, which hold
   * values of their own at any depth: arrays, records, and instances, each of
   * which overrides this, and implements {@link #_impl_equalsShallow}.
   */
  static IS_CONTAINER = false;

  /**
   * @type {?string} The type name of this class's instances. `null` here;
   * each concrete subclass defines it.
   */
  static TYPE_NAME = null;

  /**
   * @type {Map<string, ValueClass>} The registered classes, by type
   * name.
   */
  static #classes = new Map();

  /**
   * @type {Set<string>} The type names of the registered classes whose
   * values are containers (see {@link #IS_CONTAINER}), for telling one by its
   * type name alone.
   */
  static #containerTypeNames = new Set();

  /**
   * @type {Map<string, { hash: (value: BaseFabricValue) => BaseFabricValue }>}
   * The registered hash algorithm implementations, by name.
   */
  static #hashers = new Map();

  /**
   * @type {string} What the name of a member of the model protocol begins
   * with, before the method's name.
   */
  static #MEMBER_PREFIX = '_model_';

  /**
   * @type {WeakMap<Function, number>} How many optional arguments each
   * member of the model protocol that has any takes.
   */
  static #optionalCounts = new WeakMap();

  /**
   * @type {Map<string, BaseFabricValue>} Cache of `type` values (symbols), by
   * type name.
   */
  static #typeValues = new Map();

  /**
   * @returns {Array<string>} The names of the registered hash algorithms, in
   *   registration order. Empty until `registerHashAlgorithm()` is called,
   *   which `Fabrival.init()` does for Flan's `fid1`.
   */
  static get HASH_ALGORITHMS() {
    return [...BaseFabricValue.#hashers.keys()];
  }

  /** @returns {Array<string>} The names of all the types, alphabetically. */
  static get typeNames() {
    return [...BaseFabricValue.#classes.keys()].sort();
  }

  /**
   * Gets the class for the given type name.
   *
   * @param {string} typeName The type name.
   * @returns {ValueClass} The class.
   * @throws {FabrivalArgumentError} Thrown if there is no such type.
   */
  static classForTypeName(typeName) {
    const result = BaseFabricValue.#classes.get(typeName);

    if (result === undefined) {
      throw FabrivalArgumentError.unknownTypeName(typeName);
    }

    return result;
  }

  /**
   * Checks that the given thing is a `FabricValue`, returning it if so.
   *
   * @param {*} value The thing in question.
   * @returns {BaseFabricValue} `value`.
   * @throws {FabrivalArgumentError} Thrown if `value` is not a `FabricValue`.
   */
  static mustBeValue(value) {
    if (!(value instanceof BaseFabricValue)) {
      throw FabrivalArgumentError.notFabricValue(value);
    }

    return value;
  }

  /**
   * Registers a class as the implementation of a hash algorithm. The class's
   * static `NAME` is the algorithm's name, whose symbol is the tag of the
   * hashes it makes, and its static `hash(value)` returns the `hash` value.
   * Registering a class again under its own name is a no-op; registering a
   * different class under a taken name is an error. `Fabrival.init()` calls
   * this for Flan's algorithms and for any a program adds.
   *
   * @param {{ NAME: string, hash: (value: BaseFabricValue) => BaseFabricValue
   *   }} hasher The implementation class.
   * @throws {FabrivalArgumentError} Thrown if `hasher` lacks a non-empty
   *   string `NAME` or a `hash` function, or if its name is already
   *   registered to a different class.
   */
  static registerHashAlgorithm(hasher) {
    const name = hasher?.NAME;

    if ((typeof name !== 'string') || (name === '')) {
      throw FabrivalArgumentError.mustHaveProperty('hasher', 'NAME', 'string');
    } else if (typeof hasher.hash !== 'function') {
      throw FabrivalArgumentError.mustHaveProperty('hasher', 'hash', 'function');
    }

    const registered = BaseFabricValue.#hashers.get(name);

    if (registered === undefined) {
      BaseFabricValue.#hashers.set(name, hasher);
    } else if (registered !== hasher) {
      throw FabrivalArgumentError.hashAlgorithmTaken(name);
    }
  }

  /**
   * Gets how many optional arguments a member of the model protocol takes,
   * after the ones its function declares: `0` unless its class said
   * otherwise with {@link BaseFabricValue._prot_optionalArguments}. The
   * language runtime calls this, to check a method call's argument count.
   *
   * @param {Function} method The member, a function.
   * @returns {number} The count.
   */
  static optionalArgumentsOf(method) {
    return BaseFabricValue.#optionalCounts.get(method) ?? 0;
  }

  /**
   * Declares that a method of the calling class (`this`) takes optional
   * arguments after its required ones. The member declares the required
   * ones as plain parameters and each optional one with a default of `null`,
   * so that the function's `length` is the count of the required ones; the
   * runtime passes only the arguments given. Each class with such a method
   * calls this from its static block.
   *
   * @param {string} name The method's name.
   * @param {number} count How many optional arguments it takes, a positive
   *   integer.
   */
  static _prot_optionalArguments(name, count) {
    const member = `${BaseFabricValue.#MEMBER_PREFIX}${name}`;
    const method = /** @type {*} */ (this.prototype)[member];

    if (typeof method !== 'function') {
      throw FabrivalArgumentError.mustBe('name', 'name of a model method');
    } else if (!Number.isInteger(count) || (count < 1)) {
      throw FabrivalArgumentError.mustBe('count', 'positive integer');
    }

    BaseFabricValue.#optionalCounts.set(method, count);
  }

  /**
   * Registers the calling class (`this`) as the class for its `TYPE_NAME`.
   * Each concrete subclass calls this from its static block.
   */
  static _prot_register() {
    const typeName = this.TYPE_NAME;

    if (typeof typeName !== 'string') {
      throw FabrivalInternalError.missingTypeName(this.name);
    } else if (BaseFabricValue.#classes.has(typeName)) {
      throw FabrivalInternalError.duplicateTypeName(typeName);
    }

    BaseFabricValue.#classes.set(typeName, this);

    if (this.IS_CONTAINER) {
      BaseFabricValue.#containerTypeNames.add(typeName);
    }
  }

  /**
   * Gets the `boolean` value for a JS boolean, from the class registered for
   * the type, so that this module need not import it.
   *
   * @param {boolean} flag The JS boolean.
   * @returns {BaseFabricValue} The corresponding value.
   */
  static #booleanValueFor(flag) {
    const FabricBoolean =
      /** @type {*} */ (BaseFabricValue.classForTypeName('boolean'));

    return flag ? FabricBoolean.TRUE : FabricBoolean.FALSE;
  }

  /**
   * Gets the `type` value (a `FabricValue` of type `symbol`) for a type name,
   * constructing and caching it on first use, so that each type has one.
   *
   * @param {string} typeName The type name.
   * @returns {BaseFabricValue} The corresponding `type` value.
   */
  static #typeValueFor(typeName) {
    let result = BaseFabricValue.#typeValues.get(typeName);

    if (result === undefined) {
      const FabricSymbol = BaseFabricValue.classForTypeName('symbol');

      result = new FabricSymbol(typeName);
      BaseFabricValue.#typeValues.set(typeName, result);
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
