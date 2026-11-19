import { FabrivalArgumentError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricArray } from '#x/FabricArray';
import { FabricInstance } from '#x/FabricInstance';
import { FabricRecord } from '#x/FabricRecord';
import { FabricString } from '#x/FabricString';
import { FabricSymbol } from '#x/FabricSymbol';

/**
 * The runtime library's `globals`: what the host of an evaluation makes
 * available to it, as a value. `fvi` binds one as the variable `globals`.
 * It is an `instance` (not a type of its own: `.type` is `@instance`,
 * `typeNames` does not list it, and this class is not registered) tagged
 * {@link FabricGlobals.TAG}, in the `core.` namespace the standard execution
 * environment reserves by convention, whose payload is a record of three
 * fields: `args` (the arguments handed to the evaluation, an array of
 * values, each translated from a raw argument as the host chose), `argv`
 * (the invocation's raw arguments, an array of strings, the program first),
 * and `env` (the environment variables, a record of strings). The getter calls
 * `.args`, `.argv`, and `.env` are shortcuts to those payload fields.
 *
 * As an instance it is hashed and compared like any other: an instance parsed
 * from `#core.Globals { ... }` is equal to a globals with the same payload, and
 * nothing distinguishes them afterward. Its tag has a prefix and no version, so
 * it is outside the interchange tag syntax: the FVAL1 and FVJ1 writers throw a
 * runtime error for it, and the `debug` writer writes it as the instance it is.
 */
export class FabricGlobals extends FabricInstance {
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

    const argvItems = argv.items();

    while (argvItems.next()) {
      const element = argvItems.element;

      if ((element === null) || (element.typeName !== 'string')) {
        throw FabrivalArgumentError.mustBe('argv', 'FabricArray of strings');
      }
    }

    if (args.size !== args.length) {
      throw FabrivalArgumentError.mustBe('args', 'FabricArray without holes');
    }

    super(FabricGlobals.TAG,
      new FabricRecord([['args', args], ['argv', argv], ['env', env]]));
  }

  //
  // Instance members
  //

  /** @returns {FabricArray} The arguments handed to the evaluation. */
  get args() {
    return /** @type {FabricArray} */ (this.#field('args'));
  }

  /** @returns {FabricArray} The raw arguments, the program first. */
  get argv() {
    return /** @type {FabricArray} */ (this.#field('argv'));
  }

  /** @returns {FabricRecord} The environment variables. */
  get env() {
    return /** @type {FabricRecord} */ (this.#field('env'));
  }

  /**
   * @returns {FabricArray} The model method `get args`: a shortcut to the
   * payload's `args`.
   */
  ['_model_get args']() {
    return this.args;
  }

  /**
   * @returns {FabricArray} The model method `get argv`: a shortcut to the
   * payload's `argv`.
   */
  ['_model_get argv']() {
    return this.argv;
  }

  /**
   * @returns {FabricRecord} The model method `get env`: a shortcut to the
   * payload's `env`.
   */
  ['_model_get env']() {
    return this.env;
  }

  /**
   * Gets a field of the payload.
   *
   * @param {string} name The field name.
   * @returns {BaseFabricValue} The field's value.
   */
  #field(name) {
    const payload = /** @type {FabricRecord} */ (this.payload);

    return /** @type {BaseFabricValue} */ (payload.getElseNull(name));
  }

  //
  // Static members
  //

  /**
   * @type {FabricSymbol} The tag, `@core.Globals`: in the `core.`
   * namespace, with no version, since a globals is not for interchange.
   */
  static TAG = new FabricSymbol('core.Globals');

  /**
   * Constructs an instance from plain JS values: the host's own
   * representation of each part.
   *
   * @param {object} parts The parts.
   * @param {object|Map<string, string>} parts.env The environment variables,
   *   name to value, as a plain object (such as Node's `process.env`) or a
   *   `Map`. Only string values are taken.
   * @param {Array<string>} parts.argv The raw arguments, the program first,
   *   with no holes.
   * @param {Array<BaseFabricValue>} parts.args The arguments handed to the
   *   evaluation, already translated into values, with no holes.
   * @returns {FabricGlobals} The instance.
   */
  static from({ env, argv, args }) {
    if ((env === null) || (typeof env !== 'object')) {
      throw FabrivalArgumentError.mustBeOneOf('env', ['object', 'Map']);
    } else if (!Array.isArray(argv)) {
      throw FabrivalArgumentError.mustBe('argv', 'Array<string>');
    }

    // We visit each array by index, and stop at its first hole, which is
    // an error, so that the work is in proportion to the elements however
    // long the array. A hole in `argv` reads as `undefined`, which is not a
    // string.
    const argvBuilder = new FabricArray.Builder();

    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i];

      if (typeof arg !== 'string') {
        throw FabrivalArgumentError.mustBe('argv', 'Array<string>');
      }

      argvBuilder.addElement(new FabricString(arg));
    }

    if (!Array.isArray(args)) {
      throw FabrivalArgumentError.mustBe('args', 'Array<FabricValue>');
    }

    const argsBuilder = new FabricArray.Builder();

    for (let i = 0; i < args.length; i++) {
      if (!(i in args)) {
        throw FabrivalArgumentError.mustBe('args', 'Array<FabricValue>');
      }

      argsBuilder.addElement(BaseFabricValue.mustBeValue(args[i]));
    }

    const envEntries = (env instanceof Map)
      ? [...env.entries()]
      : Object.entries(env);
    const envRecord  = new FabricRecord(
      envEntries
        .filter(([key_unused, value]) => typeof value === 'string')
        .map(([key, value]) => [key, new FabricString(value)]));

    return new FabricGlobals(
      envRecord, argvBuilder.build(), argsBuilder.build());
  }

  static {
    // Deliberately not registered: this is an `instance`, not a type.
    Object.freeze(this);
  }
}
