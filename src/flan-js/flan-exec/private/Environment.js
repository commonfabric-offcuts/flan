import { BaseFabricValue } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { Cell } from '#p/Cell';
import { GuardedCell } from '#p/GuardedCell';

/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */

/**
 * An environment: the bindings of variable names to values that an
 * expression is evaluated in. A name may also be bound to `void` (see
 * {@link #withVoid}), as an omitted optional argument is: it is bound, but
 * referring to it produces `void`. And a name may be bound to a
 * {@link Cell} (see {@link #withCell}), as a mutable declaration's
 * is: referring to it produces the cell's value at the time, or `void`
 * for an optional cell which holds none. Instances are immutable (though
 * a cell bound in one is not); {@link #with} makes a new one from an
 * existing one. The context that evaluates expressions
 * decides what is bound (`fvi` binds `it` to the value read, or does not bind
 * `it` at all with `--no-read`), and an expression that refers to an unbound
 * name fails with a runtime error when it is evaluated. An environment is a
 * general facility, names and values and nothing of Flan's syntax: Flan's
 * errors are worded where Flan is evaluated.
 */
export class Environment {
  /**
   * @type {Map<string, ?(BaseFabricValue|Cell|GuardedCell)>} The bindings,
   * `null` for a name bound to `void`.
   */
  #bindings;

  /**
   * @type {?IotaFactory} The maker of the `iota`s of the vat this
   * environment is of, or `null` if it is not of a vat.
   */
  #iotaFactory;

  /**
   * @type {boolean} Whether any binding may be to a cell, so that a lookup
   * must check (with none, as in a program with no `let`, a lookup takes the
   * bound value as it is).
   */
  #hasCells;

  /**
   * Constructs an instance. Use {@link Environment.EMPTY},
   * {@link Environment.fromBindings}, and {@link #with} rather than calling
   * this directly.
   *
   * @param {Map<string, ?(BaseFabricValue|Cell|GuardedCell)>} bindings The
   *   bindings, `null` for a name bound to `void`, which this instance takes
   *   ownership of.
   * @param {?IotaFactory} [iotaFactory] The maker of the `iota`s of the vat
   *   this environment is of, or `null` (the default) if it is not of a vat.
   * @param {boolean} [hasCells] Whether any binding may be to a cell
   *   (`false` by default).
   */
  constructor(bindings, iotaFactory = null, hasCells = false) {
    this.#bindings    = bindings;
    this.#iotaFactory = iotaFactory;
    this.#hasCells    = hasCells;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {?IotaFactory} The maker of the `iota`s of the vat this
   * environment is of (which evaluation uses to make an object, such as an
   * breaker), or `null` if it is not of a vat. Every environment made from a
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
   * Gets the cell the given name is bound to, or else `null` if it is not
   * bound to a cell (if it is bound to a value, or to `void`, or not bound at
   * all).
   *
   * @param {string} name The name.
   * @returns {?Cell} The cell, or `null` if there is none.
   */
  cellElseNull(name) {
    const bound = this.#bindings.get(Environment.#checkName(name));

    return (bound instanceof Cell) ? bound : null;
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
   * Gets the value bound to the given name (for a name bound to a cell, the
   * cell's value now), or else `null` if it is not bound or is bound to
   * `void` ({@link #has} tells the two apart).
   *
   * @param {string} name The name.
   * @returns {?BaseFabricValue} Its value, or `null` if it has none.
   */
  lookupElseNull(name) {
    const bound = this.#bindings.get(Environment.#checkName(name)) ?? null;

    if (this.#hasCells
        && ((bound instanceof Cell) || (bound instanceof GuardedCell))) {
      return bound.value;
    }

    // Otherwise, what is bound is a value, or `null` for `void`.
    return /** @type {?BaseFabricValue} */ (bound);
  }

  /**
   * Gets the raw entry bound to the given variable: a `BaseFabricValue`, a
   * `Cell`, `null` for one bound to `void`, or {@link Environment.UNBOUND} if
   * it is not bound, as no breaker is in an environment. Used when building a
   * root `ExecFrame` from a host environment.
   *
   * @param {import('@this/flan-ast').Id} id The variable's id.
   * @returns {?(BaseFabricValue|Cell|GuardedCell|symbol)} The raw binding, or
   *   {@link Environment.UNBOUND} if it is not bound.
   */
  rawBindingOf(id) {
    const bound = (typeof id === 'string')
      ? this.#bindings.get(id)
      : undefined;

    return (bound === undefined) ? Environment.UNBOUND : bound;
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
    return this.withAll([[name, value]]);
  }

  /**
   * Makes an environment like this one, with each of the given names bound to
   * its value (replacing any existing binding of that name).
   *
   * @param {Iterable<[string, BaseFabricValue]>} added The bindings, each a
   *   name (any string) and its value; a later one of a name replaces an
   *   earlier one.
   * @returns {Environment} The new environment.
   */
  withAll(added) {
    const bindings = new Map(this.#bindings);

    for (const [name, value] of added) {
      Environment.#checkName(name);
      BaseFabricValue.mustBeValue(value);
      bindings.set(name, value);
    }

    return new Environment(bindings, this.#iotaFactory, this.#hasCells);
  }

  /**
   * Makes an environment like this one, with the given name bound to the
   * given cell (replacing any existing binding of that name): referring to
   * the name produces the cell's value at the time, and every environment
   * made from the new one shares the cell.
   *
   * @param {string} name The name, any string.
   * @param {Cell} cell The cell.
   * @returns {Environment} The new environment.
   */
  withCell(name, cell) {
    Environment.#checkName(name);

    if (!(cell instanceof Cell)) {
      throw FlanArgError.mustBe('cell', 'Cell');
    }

    const bindings = new Map(this.#bindings);

    bindings.set(name, cell);
    return new Environment(bindings, this.#iotaFactory, true);
  }

  /**
   * Makes an environment like this one, with the given name bound to the
   * given guarded cell (replacing any existing binding of that name):
   * referring to the name produces the cell's value at the time, and
   * assignments check the cell's guard.
   *
   * @param {string} name The name, any string.
   * @param {GuardedCell} cell The guarded cell.
   * @returns {Environment} The new environment.
   */
  withGuardedCell(name, cell) {
    Environment.#checkName(name);

    if (!(cell instanceof GuardedCell)) {
      throw FlanArgError.mustBe('cell', 'GuardedCell');
    }

    const bindings = new Map(this.#bindings);

    bindings.set(name, cell);
    return new Environment(bindings, this.#iotaFactory, true);
  }

  /**
   * Makes an environment like this one, with the given name bound to
   * `void` (replacing any existing binding of that name): the name is bound,
   * so it is not an unbound variable, but referring to it produces `void`.
   *
   * @param {string} name The name, any string.
   * @returns {Environment} The new environment.
   */
  withVoid(name) {
    Environment.#checkName(name);

    const bindings = new Map(this.#bindings);

    bindings.set(name, null);
    return new Environment(bindings, this.#iotaFactory, this.#hasCells);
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
   *   the environment is of, or `null` (the default) if it is not of a vat.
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
