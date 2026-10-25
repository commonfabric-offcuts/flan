import { BaseFabricValue } from '#x/data-model/BaseFabricValue';
import { FabricString } from '#x/data-model/FabricString';


/**
 * A `FabricValue` of type `regExp`: a regular expression, as its pattern
 * (`source`), its flag string (`flags`), and the name of the dialect it is
 * written in (`flavor`). All three are strings, and the language attaches no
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
    Object.freeze(this);
  }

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

  /** @override */
  get _model_flags() {
    return this.#flags;
  }

  /** @override */
  get _model_flavor() {
    return this.#flavor;
  }

  /** @override */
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
