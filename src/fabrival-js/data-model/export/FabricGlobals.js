import { FabrivalArgumentError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricArray } from '#x/FabricArray';
import { FabricInstance } from '#x/FabricInstance';
import { FabricRecord } from '#x/FabricRecord';
import { FabricString } from '#x/FabricString';
import { Hole } from '#x/Hole';

/**
 * The runtime library's `globals`: what the host of an evaluation makes
 * available to it, as a value. `fvi` binds one as the variable `globals`.
 * It is an `instance` (not a type of its own: `.type` is `"instance"`,
 * `typeNames` does not list it, and this class is not registered) whose
 * tag is the placeholder {@link FabricGlobals.TAG} and whose payload is a
 * record of three fields: `args` (the arguments handed to the evaluation,
 * an array of values, each translated from a raw argument as the host
 * chose), `argv` (the invocation's raw arguments, an array of strings, the
 * program first), and `env` (the environment variables, a record of
 * strings). The accessors `.args`, `.argv`, and `.env` are shortcuts to
 * those payload fields.
 *
 * It is a *runtime value*: it is for looking inside of, not for carrying
 * around. Writing one, or a value containing one, is refused in every format
 * (so the placeholder tag never reaches output), and so is hashing one; both
 * until the implementation-reserved namespace such values will live in is
 * designed. The refusal keys on the value being this class (its
 * `runtimeName`), not on its tag: an ordinary instance tagged `Globals@1`
 * which was parsed from text is just an instance, written and hashed like
 * any other. Death before confusion!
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

    super(FabricGlobals.TAG,
      new FabricRecord([['args', args], ['argv', argv], ['env', env]]));
  }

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

  /** @override */
  get runtimeName() {
    return 'globals';
  }

  /**
   * @returns {FabricArray} The model accessor `.args`: a shortcut to the
   * payload's `args`.
   */
  get _model_args() {
    return this.args;
  }

  /**
   * @returns {FabricArray} The model accessor `.argv`: a shortcut to the
   * payload's `argv`.
   */
  get _model_argv() {
    return this.argv;
  }

  /**
   * @returns {FabricRecord} The model accessor `.env`: a shortcut to the
   * payload's `env`.
   */
  get _model_env() {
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

    return /** @type {BaseFabricValue} */ (payload.getOrNull(name));
  }

  //
  // Static members
  //

  /**
   * @type {string} The placeholder tag. The implementation-reserved
   * namespace that runtime-library instances will be tagged in is not
   * designed yet; until it is, this tag is never written out (writing is
   * refused), so nothing commits to it.
   */
  static TAG = 'Globals@1';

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
    // Deliberately not registered: this is an `instance`, not a type.
    Object.freeze(this);
  }
}
