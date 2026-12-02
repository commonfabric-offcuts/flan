import { BaseFabricValue } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */

/**
 * An environment: the bindings of variable names to values that an
 * expression is evaluated in. A name may also be bound to no value (see
 * {@link #withVoid}), as an omitted optional parameter is: it is bound, but
 * referring to it produces no value. Instances are immutable; {@link #with}
 * makes a new one from an existing one. The context that evaluates expressions
 * decides what is bound (`fvi` binds `it` to the value read, or does not bind
 * `it` at all with `--no-read`), and an expression that refers to an unbound
 * name fails with a runtime error when it is evaluated. An environment is a
 * general facility, names and values and nothing of Flan's syntax: Flan's
 * errors are worded where Flan is evaluated.
 */
export class Environment {
  /**
   * @type {Map<string, ?BaseFabricValue>} The bindings, `null` for a name
   * bound to no value.
   */
  #bindings;

  /**
   * @type {?IotaFactory} The maker of the `iota`s of the vat this
   * environment is of, or `null` if it is of none.
   */
  #iotaFactory;

  /**
   * Constructs an instance. Use {@link Environment.EMPTY},
   * {@link Environment.fromBindings}, and {@link #with} rather than calling
   * this directly.
   *
   * @param {Map<string, ?BaseFabricValue>} bindings The bindings, `null`
   *   for a name bound to no value, which this instance takes ownership
   *   of.
   * @param {?IotaFactory} [iotaFactory] The maker of the `iota`s of the vat
   *   this environment is of, or `null` (the default) if it is of none.
   */
  constructor(bindings, iotaFactory = null) {
    this.#bindings    = bindings;
    this.#iotaFactory = iotaFactory;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {?IotaFactory} The maker of the `iota`s of the vat this
   * environment is of (which evaluation uses to make an object, such as an
   * breaker), or `null` if it is of none. Every environment made from a
   * vat's global environment is of that vat.
   */
  get iotaFactory() {
    return this.#iotaFactory;
  }

  /** @returns {ReadonlyArray<string>} The bound names, sorted. */
  get names() {
    return Object.freeze([...this.#bindings.keys()].sort());
  }

  /**
   * Indicates whether the given name is bound, to a value or to no value.
   *
   * @param {string} name The name.
   * @returns {boolean} Whether it is bound.
   */
  has(name) {
    return this.#bindings.has(Environment.#checkName(name));
  }

  /**
   * Gets the value bound to the given name, which must be bound to a value.
   *
   * @param {string} name The name.
   * @returns {BaseFabricValue} Its value.
   * @throws {FabrivalArgumentError} Thrown if the name is not bound, or is
   *   bound to no value.
   */
  lookup(name) {
    const result = this.lookupElseNull(name);

    if (result === null) {
      throw FabrivalArgumentError.unboundName(name);
    }

    return result;
  }

  /**
   * Gets the value bound to the given name, or else `null` if it is not
   * bound or is bound to no value ({@link #has} tells the two apart).
   *
   * @param {string} name The name.
   * @returns {?BaseFabricValue} Its value, or `null` if it has none.
   */
  lookupElseNull(name) {
    return this.#bindings.get(Environment.#checkName(name)) ?? null;
  }

  /**
   * Makes an environment like this one, with the given name bound to the
   * given value (replacing any existing binding of that name).
   *
   * @param {string} name The name, any string.
   * @param {BaseFabricValue} value The value.
   * @returns {Environment} The new environment.
   */
  with(name, value) {
    Environment.#checkName(name);
    BaseFabricValue.mustBeValue(value);

    const bindings = new Map(this.#bindings);

    bindings.set(name, value);
    return new Environment(bindings, this.#iotaFactory);
  }

  /**
   * Makes an environment like this one, with the given name bound to no
   * value (replacing any existing binding of that name): the name is bound,
   * so it is no unbound variable, but referring to it produces no value.
   *
   * @param {string} name The name, any string.
   * @returns {Environment} The new environment.
   */
  withVoid(name) {
    Environment.#checkName(name);

    const bindings = new Map(this.#bindings);

    bindings.set(name, null);
    return new Environment(bindings, this.#iotaFactory);
  }

  //
  // Static members
  //

  /** @type {Environment} The environment with no bindings. */
  static EMPTY = new Environment(new Map());

  /**
   * Makes an environment with the given bindings, as a list of bindings
   * such as a vat's built-in objects (`@this/std-core`'s `BuiltIns.make()`)
   * comes in.
   *
   * @param {Iterable<[string, BaseFabricValue]>} bindings The bindings, each
   *   a name (any string) and its value, as a `Map` iterates them; a later
   *   binding of a name replaces an earlier one.
   * @param {?IotaFactory} [iotaFactory] The maker of the `iota`s of the vat
   *   the environment is of, or `null` (the default) if it is of none.
   * @returns {Environment} The environment.
   */
  static fromBindings(bindings, iotaFactory = null) {
    const result = new Map();

    for (const [name, value] of bindings) {
      Environment.#checkName(name);
      BaseFabricValue.mustBeValue(value);
      result.set(name, value);
    }

    return new Environment(result, iotaFactory);
  }

  /**
   * Checks that a name is a string: any string is a name.
   *
   * @param {string} name The name.
   * @returns {string} `name`.
   */
  static #checkName(name) {
    if (typeof name !== 'string') {
      throw FabrivalArgumentError.mustBe('name', 'string');
    }

    return name;
  }

  static {
    Object.freeze(this);
  }
}
