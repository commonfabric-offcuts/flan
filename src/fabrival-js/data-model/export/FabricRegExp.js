import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricString } from '#x/FabricString';

/**
 * A `FabricValue` of type `regExp`: a regular expression, as its pattern
 * (`source`), its flag string (`flags`), and the name of the dialect it is
 * written in (`flavor`). All three are strings, and Flan attaches no
 * meaning to any of them; in particular the pattern is not validated.
 */
export class FabricRegExp extends BaseFabricValue {
  /** @type {FabricString} The pattern. */
  #source;

  /** @type {FabricString} The flags. */
  #flags;

  /** @type {FabricString} The dialect name. */
  #flavor;

  /**
   * Constructs an instance.
   *
   * @param {string|FabricString} source The pattern.
   * @param {string|FabricString} flags The flag string.
   * @param {string|FabricString} flavor The dialect name.
   */
  constructor(source, flags, flavor) {
    super();

    this.#source = FabricString.from(source);
    this.#flags  = FabricString.from(flags);
    this.#flavor = FabricString.from(flavor);
  }

  //
  // Instance members
  //

  /** @returns {string} The flag string. */
  get flags() {
    return this.#flags.value;
  }

  /** @returns {string} The dialect name. */
  get flavor() {
    return this.#flavor.value;
  }

  /** @returns {string} The pattern. */
  get source() {
    return this.#source.value;
  }

  /** @override */
  _impl_equals(other) {
    return (this.source === other.source)
      && (this.flags === other.flags)
      && (this.flavor === other.flavor);
  }

  /** @returns {FabricString} The model accessor `.flags`: the flags. */
  get _model_flags() {
    return this.#flags;
  }

  /** @returns {FabricString} The model accessor `.flavor`: the flavor. */
  get _model_flavor() {
    return this.#flavor;
  }

  /** @returns {FabricString} The model accessor `.source`: the source. */
  get _model_source() {
    return this.#source;
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'regExp';

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
