import { BaseFabricValue } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';


/**
 * One step of an accessor expression: either the bracket form, holding the
 * key or index as a value, or the getter form, holding the accessor name.
 * Every step also carries its source text, for error messages. Make one with
 * {@link Step.bracket} or {@link Step.getter}.
 */
export class Step {
  /** @type {string} The kind, `bracket` or `getter`. */
  #kind;

  /** @type {string} The step's source text, whitespace trimmed. */
  #text;

  /** @type {?BaseFabricValue} For the bracket form, the key or index. */
  #key;

  /** @type {?string} For the getter form, the accessor name. */
  #name;

  /**
   * Constructs an instance. Use the static factories rather than calling
   * this directly.
   *
   * @param {string} kind The kind, `bracket` or `getter`.
   * @param {string} text The step's source text.
   * @param {?BaseFabricValue} key For the bracket form, the key or index.
   * @param {?string} name For the getter form, the accessor name.
   */
  constructor(kind, text, key, name) {
    if (!Step.KINDS.includes(kind)) {
      throw FabrivalArgumentError.mustBeOneOf('kind', Step.KINDS);
    } else if (typeof text !== 'string') {
      throw FabrivalArgumentError.mustBe('text', 'string');
    } else if ((kind === 'bracket') !== (key instanceof BaseFabricValue)) {
      throw FabrivalArgumentError.mustBe('key', 'BaseFabricValue for `bracket`');
    } else if ((kind === 'getter') !== (typeof name === 'string')) {
      throw FabrivalArgumentError.mustBe('name', 'string for `getter`');
    }

    this.#kind = kind;
    this.#text = text;
    this.#key  = key;
    this.#name = name;
    Object.freeze(this);
  }

  /**
   * @returns {BaseFabricValue} For the bracket form, the key or index.
   * @throws {FabrivalArgumentError} Thrown if this is a getter-form step.
   */
  get key() {
    if (this.#key === null) {
      throw FabrivalArgumentError.mustBe('step', 'bracket-form step');
    }

    return this.#key;
  }

  /** @returns {string} The kind, `bracket` or `getter`. */
  get kind() {
    return this.#kind;
  }

  /**
   * @returns {string} For the getter form, the accessor name.
   * @throws {FabrivalArgumentError} Thrown if this is a bracket-form step.
   */
  get name() {
    if (this.#name === null) {
      throw FabrivalArgumentError.mustBe('step', 'getter-form step');
    }

    return this.#name;
  }

  /** @returns {string} The step's source text, whitespace trimmed. */
  get text() {
    return this.#text;
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} The kinds. */
  static KINDS = Object.freeze(['bracket', 'getter']);

  /**
   * Makes a bracket-form step.
   *
   * @param {string} text The step's source text.
   * @param {BaseFabricValue} key The key or index.
   * @returns {Step} The step.
   */
  static bracket(text, key) {
    return new Step('bracket', text, key, null);
  }

  /**
   * Makes a getter-form step.
   *
   * @param {string} text The step's source text.
   * @param {string} name The accessor name.
   * @returns {Step} The step.
   */
  static getter(text, name) {
    return new Step('getter', text, null, name);
  }

  static {
    Object.freeze(this);
  }
}
