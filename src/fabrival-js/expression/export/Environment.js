import { BaseFabricValue } from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

import { Variable } from '#p/Variable';

/**
 * An environment: the bindings of variable names to values that an
 * expression is evaluated in. Instances are immutable; {@link #with} makes a
 * new one from an existing one. The context that evaluates expressions
 * decides what is bound (`fvi` binds `it` to the value read, or does not bind
 * `it` at all with `--no-read`), and an expression that refers to an unbound
 * name fails with a runtime error when it is evaluated.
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
   * Gets the value bound to the given name.
   *
   * @param {string} name The name.
   * @returns {BaseFabricValue} Its value.
   * @throws {FabrivalRuntimeError} Thrown if the name is not bound.
   */
  lookup(name) {
    const result = this.#bindings.get(Environment.#checkName(name));

    if (result === undefined) {
      throw FabrivalRuntimeError.unboundVariable(
        Variable.referenceTextOf(name));
    }

    return result;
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
   * Gets the text of a reference to the variable of the given name, as a
   * program writes it and as an error message shows it: the name itself
   * where that is a reference to it (an identifier which is not a reserved
   * word), and otherwise the `#ident("<name>")` form.
   *
   * @param {string} name The name.
   * @returns {string} The text.
   */
  static referenceTextOf(name) {
    return Variable.referenceTextOf(name);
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
