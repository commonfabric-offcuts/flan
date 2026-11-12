import { BaseFabricValue } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { Construction } from '#p/Construction';

/**
 * One step of an accessor expression: the bracket form, holding the key or
 * index as a value; the getter form, holding the accessor name; or the method
 * form, holding the method name and its arguments, each a value or a
 * {@link Construction} (which is evaluated each time the step is applied).
 * Every step also carries its source text, for error messages. Make one with
 * {@link Step.bracket}, {@link Step.getter}, or {@link Step.method}.
 */
export class Step {
  /** @type {string} The kind, one of {@link Step.KINDS}. */
  #kind;

  /** @type {string} The step's source text, whitespace trimmed. */
  #text;

  /** @type {?BaseFabricValue} For the bracket form, the key or index. */
  #key;

  /** @type {?string} For the getter and method forms, the name. */
  #name;

  /**
   * @type {?ReadonlyArray<BaseFabricValue|Construction>} For the method
   * form, the arguments.
   */
  #args;

  /** @type {boolean} Whether every argument is a value (or there are none). */
  #argsAreValues;

  /**
   * Constructs an instance. Use the static factories rather than calling
   * this directly.
   *
   * @param {string} kind The kind, one of {@link Step.KINDS}.
   * @param {string} text The step's source text.
   * @param {?BaseFabricValue} key For the bracket form, the key or index.
   * @param {?string} name For the getter and method forms, the name.
   * @param {?Array<BaseFabricValue|Construction>} args For the method form,
   *   the arguments.
   */
  constructor(kind, text, key, name, args) {
    const isBracket = (kind === 'bracket');
    const isMethod  = (kind === 'method');
    const argList   = Array.isArray(args) ? args : [];

    if (!Step.KINDS.includes(kind)) {
      throw FabrivalArgumentError.mustBeOneOf('kind', Step.KINDS);
    } else if (typeof text !== 'string') {
      throw FabrivalArgumentError.mustBe('text', 'string');
    } else if (isBracket !== (key instanceof BaseFabricValue)) {
      throw FabrivalArgumentError.mustBe('key', 'BaseFabricValue for `bracket`');
    } else if (isBracket === (typeof name === 'string')) {
      throw FabrivalArgumentError.mustBe('name', 'string for `getter` or `method`');
    } else if (isMethod !== Array.isArray(args)) {
      throw FabrivalArgumentError.mustBe('args', 'Array<BaseFabricValue|Construction> for `method`');
    } else if (!argList.every(Step.#isArgument)) {
      throw FabrivalArgumentError.mustBe('args', 'Array<BaseFabricValue|Construction>');
    }

    this.#kind = kind;
    this.#text = text;
    this.#key  = key;
    this.#name = name;
    this.#args = isMethod ? Object.freeze([...argList]) : null;
    this.#argsAreValues = argList.every((a) => a instanceof BaseFabricValue);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {ReadonlyArray<BaseFabricValue|Construction>} For the method
   * form, the arguments.
   * @throws {FabrivalArgumentError} Thrown if this is not a method-form step.
   */
  get args() {
    if (this.#args === null) {
      throw FabrivalArgumentError.mustBe('step', 'method-form step');
    }

    return this.#args;
  }

  /**
   * @returns {boolean} Whether every argument is a value, and none a
   * construction which needs evaluating (`true` for a step of another form).
   */
  get argsAreValues() {
    return this.#argsAreValues;
  }

  /**
   * @returns {BaseFabricValue} For the bracket form, the key or index.
   * @throws {FabrivalArgumentError} Thrown if this is not a bracket-form step.
   */
  get key() {
    if (this.#key === null) {
      throw FabrivalArgumentError.mustBe('step', 'bracket-form step');
    }

    return this.#key;
  }

  /** @returns {string} The kind, one of {@link Step.KINDS}. */
  get kind() {
    return this.#kind;
  }

  /**
   * @returns {string} For the getter and method forms, the name.
   * @throws {FabrivalArgumentError} Thrown if this is a bracket-form step.
   */
  get name() {
    if (this.#name === null) {
      throw FabrivalArgumentError.mustBe('step', 'getter- or method-form step');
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
  static KINDS = Object.freeze(['bracket', 'getter', 'method']);

  /**
   * Makes a bracket-form step.
   *
   * @param {string} text The step's source text.
   * @param {BaseFabricValue} key The key or index.
   * @returns {Step} The step.
   */
  static bracket(text, key) {
    return new Step('bracket', text, key, null, null);
  }

  /**
   * Makes a getter-form step.
   *
   * @param {string} text The step's source text.
   * @param {string} name The accessor name.
   * @returns {Step} The step.
   */
  static getter(text, name) {
    return new Step('getter', text, null, name, null);
  }

  /**
   * Makes a method-form step.
   *
   * @param {string} text The step's source text.
   * @param {string} name The method name.
   * @param {Array<BaseFabricValue|Construction>} args The arguments.
   * @returns {Step} The step.
   */
  static method(text, name, args) {
    return new Step('method', text, null, name, args);
  }

  /**
   * Tells whether something is a method argument: a value or a construction.
   *
   * @param {*} arg The thing.
   * @returns {boolean} Whether it is.
   */
  static #isArgument(arg) {
    return (arg instanceof BaseFabricValue) || (arg instanceof Construction);
  }

  static {
    Object.freeze(this);
  }
}
