import { FabricAccessError } from '#x/error';


/**
 * Abstract base class for all `FabricValue`s. Every one of the datatypes in
 * the language manual is a concrete subclass, and nothing else is a
 * `FabricValue`. (Notably, `Hole` is not; it is a sentinel which can only
 * appear inside an array.)
 *
 * Each value has members in two namespaces:
 *
 * * The **model protocol** is the language's accessors, as the manual defines
 *   them: one `_model_<name>` getter per name in
 *   {@link BaseFabricValue.ACCESSOR_NAMES} (`.type`, `.length`, `.size`,
 *   `.tag`, and so on), and `_model_get(key)` for the bracket form. Every one
 *   of these yields a `FabricValue`. The base implementations throw a
 *   {@link FabricAccessError} (except `_model_type`, which every value
 *   supports); subclasses override the ones that apply to them. The expression
 *   evaluator is the one reader of these members, which the linter checks.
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
   * Constructs an instance. Only subclasses may be instantiated.
   */
  constructor() {
    if (new.target === BaseFabricValue) {
      throw new TypeError('`BaseFabricValue` is abstract.');
    }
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
    throw new Error('Abstract method.');
  }

  /**
   * The model accessor `.algorithm`. Not supported here; subclasses that
   * support it override this getter.
   *
   * @throws {FabricAccessError} Always.
   */
  get _model_algorithm() {
    throw this.#unsupported('algorithm');
  }

  /**
   * The model accessor `.bytes`. Not supported here; subclasses that support
   * it override this getter.
   *
   * @throws {FabricAccessError} Always.
   */
  get _model_bytes() {
    throw this.#unsupported('bytes');
  }

  /**
   * The model accessor `.errorKind`. Not supported here; subclasses that
   * support it override this getter.
   *
   * @throws {FabricAccessError} Always.
   */
  get _model_errorKind() {
    throw this.#unsupported('errorKind');
  }

  /**
   * The model accessor `.errorMessage`. Not supported here; subclasses that
   * support it override this getter.
   *
   * @throws {FabricAccessError} Always.
   */
  get _model_errorMessage() {
    throw this.#unsupported('errorMessage');
  }

  /**
   * The model accessor `.flags`. Not supported here; subclasses that support
   * it override this getter.
   *
   * @throws {FabricAccessError} Always.
   */
  get _model_flags() {
    throw this.#unsupported('flags');
  }

  /**
   * The model accessor `.flavor`. Not supported here; subclasses that support
   * it override this getter.
   *
   * @throws {FabricAccessError} Always.
   */
  get _model_flavor() {
    throw this.#unsupported('flavor');
  }

  /**
   * The model accessor `.length`. Not supported here; subclasses that support
   * it override this getter.
   *
   * @throws {FabricAccessError} Always.
   */
  get _model_length() {
    throw this.#unsupported('length');
  }

  /**
   * The model accessor `.payload`. Not supported here; subclasses that support
   * it override this getter.
   *
   * @throws {FabricAccessError} Always.
   */
  get _model_payload() {
    throw this.#unsupported('payload');
  }

  /**
   * The model accessor `.privateKey`. Not supported here; subclasses that
   * support it override this getter.
   *
   * @throws {FabricAccessError} Always.
   */
  get _model_privateKey() {
    throw this.#unsupported('privateKey');
  }

  /**
   * The model accessor `.publicKey`. Not supported here; subclasses that
   * support it override this getter.
   *
   * @throws {FabricAccessError} Always.
   */
  get _model_publicKey() {
    throw this.#unsupported('publicKey');
  }

  /**
   * The model accessor `.reason`. Not supported here; subclasses that support
   * it override this getter.
   *
   * @throws {FabricAccessError} Always.
   */
  get _model_reason() {
    throw this.#unsupported('reason');
  }

  /**
   * The model accessor `.size`. Not supported here; subclasses that support it
   * override this getter.
   *
   * @throws {FabricAccessError} Always.
   */
  get _model_size() {
    throw this.#unsupported('size');
  }

  /**
   * The model accessor `.source`. Not supported here; subclasses that support
   * it override this getter.
   *
   * @throws {FabricAccessError} Always.
   */
  get _model_source() {
    throw this.#unsupported('source');
  }

  /**
   * The model accessor `.string`. Not supported here; subclasses that support
   * it override this getter.
   *
   * @throws {FabricAccessError} Always.
   */
  get _model_string() {
    throw this.#unsupported('string');
  }

  /**
   * The model accessor `.tag`. Not supported here; subclasses that support it
   * override this getter.
   *
   * @throws {FabricAccessError} Always.
   */
  get _model_tag() {
    throw this.#unsupported('tag');
  }

  /**
   * The model accessor `.value`. Not supported here; subclasses that support
   * it override this getter.
   *
   * @throws {FabricAccessError} Always.
   */
  get _model_value() {
    throw this.#unsupported('value');
  }

  /**
   * @returns {BaseFabricValue} The model accessor `.type`: this value's type
   * name, as a `FabricValue` of type `string`.
   */
  get _model_type() {
    return BaseFabricValue.#typeValueFor(this.typeName);
  }

  /**
   * The model's bracket form (`[key]`): gets an element or property. The base
   * implementation always throws; indexable subclasses override it, and their
   * versions return the element or property (a `FabricValue`) or throw if
   * `key` is of the wrong type or there is nothing at `key`.
   *
   * @param {BaseFabricValue} key The key or index.
   * @throws {FabricAccessError} Thrown if the value cannot be indexed.
   */
  _model_get(key) {
    BaseFabricValue.mustBeValue(key);
    throw new FabricAccessError(`Cannot index a value of type \`${this.typeName}\`.`);
  }

  /**
   * Converts a bracket-form key to a JS array index, for the indexable types
   * (array, bytes, string), or throws the appropriate access error.
   *
   * @param {BaseFabricValue} key The key.
   * @param {number} length The length of the thing being indexed.
   * @returns {number} The index, in `0 <= index < length`.
   * @throws {FabricAccessError} Thrown if `key` is not an integer or is out of
   *   range (including negative).
   */
  _prot_indexFromKey(key, length) {
    BaseFabricValue.mustBeValue(key);

    if (key.typeName !== 'integer') {
      throw new FabricAccessError(`Index must be an integer; got a value of type \`${key.typeName}\`.`);
    }

    const index = key.value;

    if ((index < 0n) || (index >= BigInt(length))) {
      throw new FabricAccessError(`Index ${index} out of range (length ${length}).`);
    }

    return Number(index);
  }

  /**
   * Constructs the error for an accessor this type does not support.
   *
   * @param {string} name The accessor name.
   * @returns {FabricAccessError} The error, ready to throw.
   */
  #unsupported(name) {
    return new FabricAccessError(`Cannot get \`.${name}\` of a value of type \`${this.typeName}\`.`);
  }

  //
  // Static members
  //

  /**
   * @type {Array<string>} The names of all the accessors (getter forms), in
   * alphabetical order. Each corresponds to a `_model_<name>` getter.
   */
  static ACCESSOR_NAMES = Object.freeze([
    'algorithm', 'bytes', 'errorKind', 'errorMessage', 'flags', 'flavor', 'length', 'payload', 'privateKey',
    'publicKey', 'reason', 'size', 'source', 'string', 'tag', 'type', 'value'
  ]);

  /**
   * @type {?string} The type name of this class's instances. `null` here;
   * each concrete subclass defines it.
   */
  static TYPE_NAME = null;

  /**
   * @type {Map<string, function(new:BaseFabricValue)>} The registered
   * classes, by type name.
   */
  static #classes = new Map();

  /** @type {Map<string, BaseFabricValue>} Cache of `type` values, by name. */
  static #typeValues = new Map();

  /** @returns {Array<string>} The names of all the types, alphabetically. */
  static get typeNames() {
    return [...BaseFabricValue.#classes.keys()].sort();
  }

  /**
   * Gets the class for the given type name.
   *
   * @param {string} typeName The type name.
   * @returns {function(new:BaseFabricValue)} The class.
   * @throws {RangeError} Thrown if there is no such type.
   */
  static classForTypeName(typeName) {
    const result = BaseFabricValue.#classes.get(typeName);

    if (result === undefined) {
      throw new RangeError(`No such type: \`${typeName}\`.`);
    }

    return result;
  }

  /**
   * Checks that the given thing is a `FabricValue`, returning it if so.
   *
   * @param {*} value The thing in question.
   * @returns {BaseFabricValue} `value`.
   * @throws {TypeError} Thrown if `value` is not a `FabricValue`.
   */
  static mustBeValue(value) {
    if (!(value instanceof BaseFabricValue)) {
      throw new TypeError(`Not a FabricValue: ${String(value)}`);
    }

    return value;
  }

  /**
   * Registers the calling class (`this`) as the class for its `TYPE_NAME`.
   * Each concrete subclass calls this from its static block.
   */
  static _prot_register() {
    const typeName = this.TYPE_NAME;

    if (typeof typeName !== 'string') {
      throw new Error(`Missing \`TYPE_NAME\` on class \`${this.name}\`.`);
    } else if (BaseFabricValue.#classes.has(typeName)) {
      throw new Error(`Duplicate registration of type \`${typeName}\`.`);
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
