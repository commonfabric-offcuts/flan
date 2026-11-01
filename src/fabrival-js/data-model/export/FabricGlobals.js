import { FabrivalArgumentError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricArray } from '#x/FabricArray';
import { FabricRecord } from '#x/FabricRecord';
import { FabricString } from '#x/FabricString';
import { Hole } from '#x/Hole';

/**
 * A `FabricValue` of type `globals`: what the host of an evaluation makes
 * available to it, as a value. `fvi` binds one as the variable `globals`.
 * It holds the environment variables (`env`, a record of strings), the
 * invocation's raw arguments (`argv`, an array of strings, the program
 * first), and the arguments handed to the evaluation (`args`, an array of
 * values, each translated from a raw argument as the host chose).
 *
 * This is the first type with no representation in the value syntax: it has
 * no literal, so the parser never produces one, and no output form, so every
 * writer refuses it (as JSON refuses a symbol). Death before confusion! It
 * also has no byte format, so it cannot be hashed. It is for looking inside
 * of, with its accessors, not for carrying around.
 */
export class FabricGlobals extends BaseFabricValue {
  /** @type {FabricRecord} The environment variables. */
  #env;

  /** @type {FabricArray} The raw arguments, the program first. */
  #argv;

  /** @type {FabricArray} The arguments handed to the evaluation. */
  #args;

  /**
   * Constructs an instance. {@link FabricGlobals.from} builds one from plain
   * JS values.
   *
   * @param {FabricRecord} env The environment variables, a record whose
   *   values are all strings.
   * @param {FabricArray} argv The raw arguments, an array of strings.
   * @param {FabricArray} args The arguments handed to the evaluation, an
   *   array of values with no holes.
   */
  constructor(env, argv, args) {
    super();

    if (!(env instanceof FabricRecord)) {
      throw FabrivalArgumentError.mustBe('env', 'FabricRecord');
    } else if (!(argv instanceof FabricArray)) {
      throw FabrivalArgumentError.mustBe('argv', 'FabricArray');
    } else if (!(args instanceof FabricArray)) {
      throw FabrivalArgumentError.mustBe('args', 'FabricArray');
    }

    for (const [key_unused, value] of env.entries()) {
      if (value.typeName !== 'string') {
        throw FabrivalArgumentError.mustBe('env', 'FabricRecord of strings');
      }
    }

    for (const element of argv.elements) {
      if ((element === Hole.INSTANCE) || (element.typeName !== 'string')) {
        throw FabrivalArgumentError.mustBe('argv', 'FabricArray of strings');
      }
    }

    for (const element of args.elements) {
      if (element === Hole.INSTANCE) {
        throw FabrivalArgumentError.mustBe('args', 'FabricArray without holes');
      }
    }

    this.#env  = env;
    this.#argv = argv;
    this.#args = args;
  }

  /** @returns {FabricArray} The arguments handed to the evaluation. */
  get args() {
    return this.#args;
  }

  /** @returns {FabricArray} The raw arguments, the program first. */
  get argv() {
    return this.#argv;
  }

  /** @returns {FabricRecord} The environment variables. */
  get env() {
    return this.#env;
  }

  /** @override */
  _impl_equals(other) {
    return this.#env.equals(other.env)
      && this.#argv.equals(other.argv)
      && this.#args.equals(other.args);
  }

  /** @returns {FabricArray} The model accessor `.args`: the arguments. */
  get _model_args() {
    return this.#args;
  }

  /** @returns {FabricArray} The model accessor `.argv`: the raw arguments. */
  get _model_argv() {
    return this.#argv;
  }

  /**
   * @returns {FabricRecord} The model accessor `.env`: the environment
   * variables.
   */
  get _model_env() {
    return this.#env;
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'globals';

  /**
   * @override
   * @type {boolean} There is no syntax for this type, primitive form
   * included.
   */
  static HAS_PRIMITIVE_FORM = false;

  /**
   * Constructs an instance from plain JS values: the host's own
   * representation of each part.
   *
   * @param {object} parts The parts.
   * @param {object|Map<string, string>} parts.env The environment variables,
   *   name to value, as a plain object (such as Node's `process.env`) or a
   *   `Map`. Only string values are taken.
   * @param {Array<string>} parts.argv The raw arguments, the program first.
   * @param {Array<BaseFabricValue>} parts.args The arguments handed to the
   *   evaluation, already translated into values.
   * @returns {FabricGlobals} The instance.
   */
  static from({ env, argv, args }) {
    if ((env === null) || (typeof env !== 'object')) {
      throw FabrivalArgumentError.mustBeOneOf('env', ['object', 'Map']);
    } else if (!Array.isArray(argv) || !argv.every((a) => typeof a === 'string')) {
      throw FabrivalArgumentError.mustBe('argv', 'Array<string>');
    } else if (!Array.isArray(args)) {
      throw FabrivalArgumentError.mustBe('args', 'Array<FabricValue>');
    }

    const envEntries = (env instanceof Map)
      ? [...env.entries()]
      : Object.entries(env);
    const envRecord  = new FabricRecord(
      envEntries
        .filter(([key_unused, value]) => typeof value === 'string')
        .map(([key, value]) => [key, new FabricString(value)]));

    return new FabricGlobals(
      envRecord,
      new FabricArray(argv.map((a) => new FabricString(a))),
      new FabricArray(args.map((a) => BaseFabricValue.mustBeValue(a))));
  }

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
