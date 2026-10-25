import { FabricAccessError } from '#x/error';


/**
 * Abstract base class for all `FabricValue`s. Every one of the twelve
 * datatypes in the language manual is a concrete subclass, and nothing else
 * is a `FabricValue`. (Notably, `Hole` is not; it is a sentinel which
 * can only appear inside an array.)
 *
 * The manual's accessors are getters here: `.type`, `.length`, `.size`,
 * `.tag`, `.payload`, `.bytes`, and `.string`. Each yields a `FabricValue`.
 * The base implementations throw a {@link FabricAccessError} (except `type`,
 * which every value supports); subclasses override the ones that apply to
 * them. The manual's bracket form is {@link #get}.
 *
 * Every instance is frozen, and every subclass has a static `TYPE_NAME` and
 * registers itself with this class (via `_prot_register()`) in its static
 * block, so that `type` values can be constructed without this module having
 * to import any subclass.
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
   * The `.bytes` of this value. Not supported here; subclasses that support
   * it override this getter.
   *
   * @throws {FabricAccessError} Always.
   */
  get bytes() {
    throw this.#unsupported('bytes');
  }

  /**
   * The `.length` of this value. Not supported here; subclasses that support
   * it override this getter.
   *
   * @throws {FabricAccessError} Always.
   */
  get length() {
    throw this.#unsupported('length');
  }

  /**
   * The `.payload` of this value. Not supported here; subclasses that support
   * it override this getter.
   *
   * @throws {FabricAccessError} Always.
   */
  get payload() {
    throw this.#unsupported('payload');
  }

  /**
   * The `.size` of this value. Not supported here; subclasses that support
   * it override this getter.
   *
   * @throws {FabricAccessError} Always.
   */
  get size() {
    throw this.#unsupported('size');
  }

  /**
   * The `.string` of this value. Not supported here; subclasses that support
   * it override this getter.
   *
   * @throws {FabricAccessError} Always.
   */
  get string() {
    throw this.#unsupported('string');
  }

  /**
   * The `.tag` of this value. Not supported here; subclasses that support
   * it override this getter.
   *
   * @throws {FabricAccessError} Always.
   */
  get tag() {
    throw this.#unsupported('tag');
  }

  /**
   * @returns {BaseFabricValue} The `.type` of this value: its type name, as a
   * `FabricValue` of type `string`.
   */
  get type() {
    return BaseFabricValue.#typeValueFor(this.typeName);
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
   * Gets an element or property, per the manual's bracket form (`[key]`). The
   * base implementation always throws; indexable subclasses override it, and
   * their versions return the element or property (a `FabricValue`) or throw
   * if `key` is of the wrong type or there is nothing at `key`.
   *
   * @param {BaseFabricValue} key The key or index.
   * @throws {FabricAccessError} Thrown if the value cannot be indexed.
   */
  get(key) {
    BaseFabricValue.mustBeValue(key);
    throw new FabricAccessError(`Cannot index a value of type \`${this.typeName}\`.`);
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
   * alphabetical order.
   */
  static ACCESSOR_NAMES = Object.freeze(['bytes', 'length', 'payload', 'size', 'string', 'tag', 'type']);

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
