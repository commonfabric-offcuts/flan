import { FabrivalArgumentError, FabrivalInternalError, FabrivalRuntimeError } from '@this/error';

/**
 * @typedef {new (...args: any[]) => BaseFabricValue} ValueClass A concrete
 * value class: any class whose instances are `FabricValue`s.
 */


/**
 * Abstract base class for all `FabricValue`s. Every one of the datatypes in
 * the language manual is a concrete subclass, and nothing else is a
 * `FabricValue`. (Notably, `Hole` is not; it is a sentinel which can only
 * appear inside an array.)
 *
 * Each value has members in two namespaces:
 *
 * * The **model protocol** is the language's accessors, as the manual defines
 *   them: a `_model_<name>` getter for each getter-form accessor a type
 *   supports (`.type`, `.length`, `.size`, `.tag`, and so on), a
 *   `_model_<name>()` method for each method-form accessor (`.hashUsing()`),
 *   the bracket form being the method named `[]` (the member `_model_[]`,
 *   a computed name, on the indexable types; since `[]` is not an identifier,
 *   only the bracket syntax reaches it). Every one of these yields a
 *   `FabricValue`. There is deliberately no list of the
 *   names anywhere: the expression evaluator resolves `.name` and `.name()`
 *   by looking the like-named member up on the value, so each class's
 *   definitions _are_ the set of accessors it supports, and a step whose
 *   member a value lacks is a runtime error. A `_model_<name>()` method
 *   declares exactly the parameters the language's method takes (no optional
 *   or rest parameters), since the evaluator takes its arity from the
 *   function's own `length`. This base class defines only `_model_type` and
 *   `_model_hashUsing()`, which every value supports. The evaluator is the one
 *   reader of these members on a value other than `this`, which the linter
 *   checks.
 * * The **implementation API** is everything else: `typeName`, `equals()`, and
 *   each class's plain-named getters and methods, which are free to return
 *   host-language values (a JS `number` for an array's `length`, a `string`
 *   for an instance's `tag`, and so on).
 *
 * Every instance is frozen, and every subclass has a static `TYPE_NAME` and
 * registers itself with this class (via `_prot_register()`) in its static
 * block, so that `_model_type` values can be constructed without this module
 * having to import any subclass.
 */
export class BaseFabricValue {
  /**
   * Constructs an instance. Only subclasses may be instantiated. The instance
   * is frozen here, so subclasses need not do it; a subclass still sets its
   * own private fields after `super()`, since freezing does not affect them.
   */
  constructor() {
    if (new.target === BaseFabricValue) {
      throw FabrivalArgumentError.abstractClass('BaseFabricValue');
    }

    Object.freeze(this);
  }

  /**
   * @returns {?string} The name this value has as a *runtime value*, one the
   * evaluating context provides beyond the language (the runtime library's
   * `globals`), or `null` for an ordinary value. A runtime value is an
   * `instance` of a class which overrides this; writers and hashers refuse
   * one by this, not by its tag, until the implementation-reserved namespace
   * such values will be written in is designed.
   */
  get runtimeName() {
    return null;
  }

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
   * their written forms.
   *
   * @param {BaseFabricValue} other The value to compare with.
   * @returns {boolean} `true` iff the two are equal.
   */
  equals(other) {
    BaseFabricValue.mustBeValue(other);
    return (other.typeName === this.typeName) && this._impl_equals(other);
  }

  /**
   * Subclass-specific equality check, called only when `other` is already
   * known to be of the same type as this value.
   *
   * @abstract
   * @param {BaseFabricValue} other_unused The other value.
   * @returns {boolean} `true` iff the two are equal.
   */
  _impl_equals(other_unused) {
    throw FabrivalInternalError.abstractMethod('_impl_equals');
  }

  /**
   * @returns {BaseFabricValue} The model accessor `.type`: this value's type
   * name, as a `FabricValue` of type `string`.
   */
  get _model_type() {
    return BaseFabricValue.#typeValueFor(this.typeName);
  }

  /**
   * Applies the `.hashUsing()` method: the argument must be a string value
   * naming one of the hash algorithms the language defines, and the result
   * is this value's hash under that algorithm, a `hash` value tagged with the
   * algorithm's name. The algorithms are the classes registered through
   * `registerHashAlgorithm()`, which `Fabrival.init()` does for the
   * language's `fid1` (`Fid1`), so that this class need not import them.
   *
   * @param {BaseFabricValue} algorithm The algorithm name, a string value.
   * @returns {BaseFabricValue} The hash.
   * @throws {FabrivalRuntimeError} Thrown if the argument is not a string, or
   *   names no algorithm.
   */
  _model_hashUsing(algorithm) {
    BaseFabricValue.mustBeValue(algorithm);

    if (algorithm.typeName !== 'string') {
      throw FabrivalRuntimeError.methodArgumentType(
        'hashUsing', 1, 'string', algorithm.typeName);
    }

    return this.hashUsing(algorithm.value);
  }

  /**
   * Hashes this value with the named algorithm. This is the implementation
   * API behind `.hashUsing()` and `.hash`.
   *
   * @param {string} name The algorithm name, one of the registered ones,
   *   {@link BaseFabricValue.HASH_ALGORITHMS}.
   * @returns {BaseFabricValue} The hash, a `hash` value tagged `name`.
   * @throws {FabrivalRuntimeError} Thrown if `name` names no registered
   *   algorithm.
   */
  hashUsing(name) {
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
   * Converts a bracket-form key to a JS array index, for the indexable types
   * (array, bytes, string), or throws the appropriate runtime error.
   *
   * @param {BaseFabricValue} key The key.
   * @param {number} length The length of the thing being indexed.
   * @returns {number} The index, in `0 <= index < length`.
   * @throws {FabrivalRuntimeError} Thrown if `key` is not an integer or is out
   *   of range (including negative).
   */
  _prot_indexFromKey(key, length) {
    BaseFabricValue.mustBeValue(key);

    if (key.typeName !== 'integer') {
      throw FabrivalRuntimeError.indexNotInteger(key.typeName);
    }

    const index = key.value;

    if ((index < 0n) || (index >= BigInt(length))) {
      throw FabrivalRuntimeError.indexOutOfRange(index, length);
    }

    return Number(index);
  }

  //
  // Static members
  //

  /**
   * @returns {Array<string>} The names of the registered hash algorithms, in
   *   registration order. Empty until `registerHashAlgorithm()` is called,
   *   which `Fabrival.init()` does for the language's `fid1`.
   */
  static get HASH_ALGORITHMS() {
    return [...BaseFabricValue.#hashers.keys()];
  }

  /**
   * @type {string} The default hash algorithm: the one `.hash` uses unless
   * whatever evaluates an expression names another. (`.hash` is the one
   * accessor with no `_model_` member: the evaluator applies it as
   * `_model_hashUsing()` with the default, since the default is the
   * evaluator's to know.) Its implementation, `Fid1`, is registered by
   * `Fabrival.init()`.
   */
  static DEFAULT_HASH_ALGORITHM = 'fid1';

  /**
   * @type {boolean} Whether this class's values can be written in the
   * primitive form `[: /<type>: <payload> :]`. `true` here, so every type has
   * the form unless its class says otherwise; the structural types (array,
   * record, instance) say otherwise, each in its own class. The value parser
   * asks {@link BaseFabricValue.hasPrimitiveForm}; there is no list.
   */
  static HAS_PRIMITIVE_FORM = true;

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
   * @type {Map<string, { hash: (value: BaseFabricValue) => BaseFabricValue }>}
   * The registered hash algorithm implementations, by name.
   */
  static #hashers = new Map();

  /** @type {Map<string, BaseFabricValue>} Cache of `type` values, by name. */
  static #typeValues = new Map();

  /** @returns {Array<string>} The names of all the types, alphabetically. */
  static get typeNames() {
    return [...BaseFabricValue.#classes.keys()].sort();
  }

  /**
   * Tells whether a type name is a registered type whose class has the
   * primitive form, per its {@link BaseFabricValue.HAS_PRIMITIVE_FORM}.
   *
   * @param {string} typeName The type name.
   * @returns {boolean} Whether it names a type with the primitive form.
   */
  static hasPrimitiveForm(typeName) {
    const cls = BaseFabricValue.#classes.get(typeName);

    return (cls !== undefined) && (cls.HAS_PRIMITIVE_FORM === true);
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
   * static `NAME` is the algorithm's name, which is also the tag of the
   * hashes it makes, and its static `hash(value)` returns the `hash` value.
   * Registering a class again under its own name is a no-op; registering a
   * different class under a taken name is an error. `Fabrival.init()` calls
   * this for the language's algorithms and for any a program adds.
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
  }

  /**
   * Gets the `type` value (a `FabricValue` of type `string`) for a type name,
   * constructing and caching it on first use.
   *
   * @param {string} typeName The type name.
   * @returns {BaseFabricValue} The corresponding `type` value.
   */
  static #typeValueFor(typeName) {
    let result = BaseFabricValue.#typeValues.get(typeName);

    if (result === undefined) {
      const FabricString = BaseFabricValue.classForTypeName('string');

      result = new FabricString(typeName);
      BaseFabricValue.#typeValues.set(typeName, result);
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
