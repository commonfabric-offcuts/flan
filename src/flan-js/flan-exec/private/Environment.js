import { BaseFabricValue } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { Variable } from '#p/Variable';

/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */

/**
 * An environment: the bindings of variable names to values that an
 * expression is evaluated in. A name may also be bound to `void` (see
 * {@link #withVoid}), as an omitted optional parameter is: it is bound, but
 * referring to it produces `void`. And a name may be bound to a
 * {@link Variable} (see {@link #withVariable}), as a mutable declaration's
 * is: referring to it produces the variable's value at the time, or `void`
 * for an optional variable which holds none. Instances are immutable (though
 * a variable bound in one is not); {@link #with} makes a new one from an
 * existing one. The context that evaluates expressions
 * decides what is bound (`fvi` binds `it` to the value read, or does not bind
 * `it` at all with `--no-read`), and an expression that refers to an unbound
 * name fails with a runtime error when it is evaluated. An environment is a
 * general facility, names and values and nothing of Flan's syntax: Flan's
 * errors are worded where Flan is evaluated.
 */
export class Environment {
  /**
   * @type {Map<string, ?(BaseFabricValue|Variable)>} The bindings, `null`
   * for a name bound to `void`.
   */
  #bindings;

  /**
   * @type {?IotaFactory} The maker of the `iota`s of the vat this
   * environment is of, or `null` if it is of none.
   */
  #iotaFactory;

  /**
   * @type {boolean} Whether any binding may be to a variable, so that a
   * lookup must check (with none, as in a program with no `let`, a lookup
   * takes the bound value as it is).
   */
  #hasVariables;

  /**
   * Constructs an instance. Use {@link Environment.EMPTY},
   * {@link Environment.fromBindings}, and {@link #with} rather than calling
   * this directly.
   *
   * @param {Map<string, ?(BaseFabricValue|Variable)>} bindings The
   *   bindings, `null` for a name bound to `void`, which this instance takes
   *   ownership of.
   * @param {?IotaFactory} [iotaFactory] The maker of the `iota`s of the vat
   *   this environment is of, or `null` (the default) if it is of none.
   * @param {boolean} [hasVariables] Whether any binding may be to a
   *   variable (`false` by default).
   */
  constructor(bindings, iotaFactory = null, hasVariables = false) {
    this.#bindings     = bindings;
    this.#iotaFactory  = iotaFactory;
    this.#hasVariables = hasVariables;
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
   * Indicates whether the given name is bound, to a value or to `void`.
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
   * @throws {FlanArgError} Thrown if the name is not bound, or is
   *   bound to `void`.
   */
  lookup(name) {
    const result = this.lookupElseNull(name);

    if (result === null) {
      throw FlanArgError.unboundName(name);
    }

    return result;
  }

  /**
   * Gets the value bound to the given name (for a name bound to a variable,
   * the variable's value now), or else `null` if it is not bound or is bound
   * to `void` ({@link #has} tells the two apart).
   *
   * @param {string} name The name.
   * @returns {?BaseFabricValue} Its value, or `null` if it has none.
   */
  lookupElseNull(name) {
    const bound = this.#bindings.get(Environment.#checkName(name)) ?? null;

    if (this.#hasVariables && (bound instanceof Variable)) {
      return bound.value;
    }

    // Otherwise, what is bound is a value, or `null` for `void`.
    return /** @type {?BaseFabricValue} */ (bound);
  }

  /**
   * Gets the raw entry bound to the given name: a `BaseFabricValue`, a
   * `Variable`, `null` for a name bound to `void`, or
   * {@link Environment.UNBOUND} if the name is not bound. Used when building
   * a root `ExecFrame` from a host environment.
   *
   * @param {string} name The name.
   * @returns {?(BaseFabricValue|Variable|symbol)} The raw binding, or
   *   {@link Environment.UNBOUND} if the name is not bound.
   */
  rawBindingOf(name) {
    const bound = this.#bindings.get(name);

    return (bound === undefined) ? Environment.UNBOUND : bound;
  }

  /**
   * Gets the variable the given name is bound to, or else `null` if it is
   * not bound to a variable (if it is bound to a value, or to `void`, or not
   * bound at all).
   *
   * @param {string} name The name.
   * @returns {?Variable} The variable, or `null` if there is none.
   */
  variableElseNull(name) {
    const bound = this.#bindings.get(Environment.#checkName(name));

    return (bound instanceof Variable) ? bound : null;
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
    return new Environment(bindings, this.#iotaFactory, this.#hasVariables);
  }

  /**
   * Makes an environment like this one, with the given name bound to the
   * given variable (replacing any existing binding of that name): referring
   * to the name produces the variable's value at the time, and every
   * environment made from the new one shares the variable.
   *
   * @param {string} name The name, any string.
   * @param {Variable} variable The variable.
   * @returns {Environment} The new environment.
   */
  withVariable(name, variable) {
    Environment.#checkName(name);

    if (!(variable instanceof Variable)) {
      throw FlanArgError.mustBe('variable', 'Variable');
    }

    const bindings = new Map(this.#bindings);

    bindings.set(name, variable);
    return new Environment(bindings, this.#iotaFactory, true);
  }

  /**
   * Makes an environment like this one, with the given name bound to
   * `void` (replacing any existing binding of that name): the name is bound,
   * so it is no unbound variable, but referring to it produces `void`.
   *
   * @param {string} name The name, any string.
   * @returns {Environment} The new environment.
   */
  withVoid(name) {
    Environment.#checkName(name);

    const bindings = new Map(this.#bindings);

    bindings.set(name, null);
    return new Environment(bindings, this.#iotaFactory, this.#hasVariables);
  }

  //
  // Static members
  //

  /** @type {Environment} The environment with no bindings. */
  static EMPTY = new Environment(new Map());

  /**
   * @type {symbol} Sentinel returned by {@link #rawBindingOf} for a name that
   * is not bound in this environment.
   */
  static UNBOUND = Symbol('unbound');

  /**
   * Makes an environment with the given bindings, as a list of bindings
   * such as a `Map` of a vat's built-in objects comes in.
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
      throw FlanArgError.mustBe('name', 'string');
    }

    return name;
  }

  static {
    Object.freeze(this);
  }
}
