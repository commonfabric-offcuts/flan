import { BaseFabricValue } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

/**
 * An environment: the bindings of variable names to values that an
 * expression is evaluated in. Instances are immutable; {@link #with} makes a
 * new one from an existing one. The context that evaluates expressions
 * decides what is bound (`fvi` binds `it` to the value read, or does not bind
 * `it` at all with `--no-read`), and an expression that refers to an unbound
 * name fails with a runtime error when it is evaluated. An environment is a
 * general facility, names and values and nothing of Flan's syntax: Flan's
 * errors are worded where Flan is evaluated.
 */
export class Environment {
  /** @type {Map<string, BaseFabricValue>} The bindings. */
  #bindings;

  /**
   * Constructs an instance. Use {@link Environment.EMPTY},
   * {@link Environment.fromBindings}, and {@link #with} rather than calling
   * this directly.
   *
   * @param {Map<string, BaseFabricValue>} bindings The bindings, which this
   *   instance takes ownership of.
   */
  constructor(bindings) {
    this.#bindings = bindings;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {ReadonlyArray<string>} The bound names, sorted. */
  get names() {
    return Object.freeze([...this.#bindings.keys()].sort());
  }

  /**
   * Indicates whether the given name is bound.
   *
   * @param {string} name The name.
   * @returns {boolean} Whether it is bound.
   */
  has(name) {
    return this.#bindings.has(Environment.#checkName(name));
  }

  /**
   * Gets the value bound to the given name, which must be bound.
   *
   * @param {string} name The name.
   * @returns {BaseFabricValue} Its value.
   * @throws {FabrivalArgumentError} Thrown if the name is not bound.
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
   * bound.
   *
   * @param {string} name The name.
   * @returns {?BaseFabricValue} Its value, or `null` if it is not bound.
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
    return new Environment(bindings);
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
   * @returns {Environment} The environment.
   */
  static fromBindings(bindings) {
    const result = new Map();

    for (const [name, value] of bindings) {
      Environment.#checkName(name);
      BaseFabricValue.mustBeValue(value);
      result.set(name, value);
    }

    return new Environment(result);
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
