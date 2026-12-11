import { FlanArgError } from '@this/flan';

/**
 * One input for `fvi` to process: either text given on the command line, or
 * a path to read (with `-` meaning stdin). Every source has a name for error
 * messages and records whether it must hold exactly one value.
 */
export class Source {
  /** @type {string} How the source is named in error messages. */
  #name;

  /** @type {?string} The text, for a command-line source; else `null`. */
  #text;

  /** @type {?string} The path to read, for a file source; else `null`. */
  #path;

  /** @type {boolean} Whether the source must hold exactly one value. */
  #oneValue;

  /**
   * Constructs an instance. Exactly one of `text` and `path` is a string.
   *
   * @param {string} name How the source is named in error messages.
   * @param {?string} text The text, for a command-line source.
   * @param {?string} path The path to read, for a file or stdin source.
   * @param {boolean} oneValue Whether the source must hold exactly one value.
   */
  constructor(name, text, path, oneValue) {
    if (typeof name !== 'string') {
      throw FlanArgError.mustBe('name', 'string');
    } else if ((typeof text === 'string') === (typeof path === 'string')) {
      throw FlanArgError.mustBeOneOf('text or path', ['string']);
    } else if (typeof oneValue !== 'boolean') {
      throw FlanArgError.mustBe('oneValue', 'boolean');
    }

    this.#name     = name;
    this.#text     = (typeof text === 'string') ? text : null;
    this.#path     = (typeof path === 'string') ? path : null;
    this.#oneValue = oneValue;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {boolean} Whether the text was given on the command line. */
  get hasText() {
    return this.#text !== null;
  }

  /** @returns {boolean} Whether the source is stdin (the path `-`). */
  get isStdin() {
    return this.#path === '-';
  }

  /** @returns {string} How the source is named in error messages. */
  get name() {
    return this.#name;
  }

  /** @returns {boolean} Whether the source must hold exactly one value. */
  get oneValue() {
    return this.#oneValue;
  }

  /**
   * @returns {string} The path to read, for a file or stdin source.
   * @throws {FlanArgError} Thrown if the text was given directly.
   */
  get path() {
    if (this.#path === null) {
      throw FlanArgError.mustBe('source', 'file source');
    }

    return this.#path;
  }

  /**
   * @returns {string} The text, for a command-line source.
   * @throws {FlanArgError} Thrown if the source is a file.
   */
  get text() {
    if (this.#text === null) {
      throw FlanArgError.mustBe('source', 'command-line source');
    }

    return this.#text;
  }

  //
  // Static members
  //

  /**
   * Makes a source for a file or stdin.
   *
   * @param {string} path The path, or `-` for stdin.
   * @param {boolean} oneValue Whether it must hold exactly one value.
   * @returns {Source} The source.
   */
  static forPath(path, oneValue) {
    return new Source((path === '-') ? 'stdin' : path, null, path, oneValue);
  }

  /**
   * Makes a source for a `--read-value` text.
   *
   * @param {number} index Its 1-based position among the `--read-value`
   *   options.
   * @param {string} text The text.
   * @returns {Source} The source.
   */
  static forValue(index, text) {
    return new Source(`--read-value #${index}`, text, null, true);
  }

  static {
    Object.freeze(this);
  }
}
