import { FabrivalArgumentError } from '@this/fabrival';


/**
 * The parsed `fvi` command line, with defaults applied: which formats to read
 * and write, how to read, where to read from, and the expression to evaluate.
 */
export class Options {
  /** @type {string} The input format name. */
  #readFormat;

  /** @type {string} The output format name. */
  #writeFormat;

  /** @type {string} The read mode, `value-stream` or `one-value`. */
  #read;

  /** @type {ReadonlyArray<string>} The `--read-from` paths, in order. */
  #readFrom;

  /** @type {?ReadonlyArray<string>} The `--value` texts, or `null`. */
  #values;

  /** @type {string} The expression text. */
  #expression;

  /** @type {?string} The default hash algorithm name, or `null` for none. */
  #defaultHash;

  /**
   * Constructs an instance.
   *
   * @param {object} parts The parts, as named by the getters: `readFormat`,
   *   `writeFormat`, `read`, `readFrom`, `values` (or `null`), `expression`,
   *   and optionally `defaultHash` (`null`, the default, for none).
   */
  constructor(parts) {
    const {
      readFormat, writeFormat, read, readFrom, values, expression,
      defaultHash = null
    } = parts;

    for (const [name, value] of [
      ['readFormat', readFormat], ['writeFormat', writeFormat],
      ['read', read], ['expression', expression]
    ]) {
      if (typeof value !== 'string') {
        throw FabrivalArgumentError.mustBe(name, 'string');
      }
    }

    if (!Options.#isStringArray(readFrom)) {
      throw FabrivalArgumentError.mustBe('readFrom', 'Array<string>');
    } else if ((values !== null) && !Options.#isStringArray(values)) {
      throw FabrivalArgumentError.mustBeOneOf('values', ['Array<string>', 'null']);
    } else if ((defaultHash !== null) && (typeof defaultHash !== 'string')) {
      throw FabrivalArgumentError.mustBeOneOf('defaultHash', ['string', 'null']);
    }

    this.#readFormat  = readFormat;
    this.#writeFormat = writeFormat;
    this.#read        = read;
    this.#readFrom    = Object.freeze([...readFrom]);
    this.#values      = (values === null) ? null : Object.freeze([...values]);
    this.#expression  = expression;
    this.#defaultHash = defaultHash;
    Object.freeze(this);
  }

  /** @returns {?string} The default hash algorithm name, or `null`. */
  get defaultHash() {
    return this.#defaultHash;
  }

  /** @returns {string} The expression text. */
  get expression() {
    return this.#expression;
  }

  /** @returns {string} The read mode, `value-stream` or `one-value`. */
  get read() {
    return this.#read;
  }

  /** @returns {string} The input format name. */
  get readFormat() {
    return this.#readFormat;
  }

  /** @returns {ReadonlyArray<string>} The `--read-from` paths, in order. */
  get readFrom() {
    return this.#readFrom;
  }

  /**
   * @returns {?ReadonlyArray<string>} The `--value` texts, in order, or
   * `null` if none was given.
   */
  get values() {
    return this.#values;
  }

  /** @returns {string} The output format name. */
  get writeFormat() {
    return this.#writeFormat;
  }

  //
  // Static members
  //

  /**
   * Indicates whether the given thing is an array of strings.
   *
   * @param {*} value The thing in question.
   * @returns {boolean} `true` iff it is.
   */
  static #isStringArray(value) {
    return Array.isArray(value) && value.every((v) => typeof v === 'string');
  }

  static {
    Object.freeze(this);
  }
}
