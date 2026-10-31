import { BaseFabricValue, FabrivalArgumentError } from '@this/fabrival';

import { ColorChoice } from '#p/ColorChoice';
import { ColorMode } from '#p/ColorMode';
import { WriteFormat } from '#p/WriteFormat';
import { PaletteOverride } from '#x/PaletteOverride';

/**
 * The parsed `fvi` command line, with defaults applied: which formats to read
 * and write, how to read, where to read from, the expression to evaluate,
 * and how to color the output.
 */
export class Options {
  /** @type {string} The input format name. */
  #readFormat;

  /** @type {WriteFormat} The output format. */
  #writeFormat;

  /** @type {string} The read mode, one of {@link Options.READ_MODES}. */
  #read;

  /** @type {ReadonlyArray<string>} The `--read-from` paths, in order. */
  #readFrom;

  /** @type {?ReadonlyArray<string>} The `--value` texts, or `null`. */
  #values;

  /** @type {string} The expression text. */
  #expression;

  /** @type {string} The default hash algorithm name. */
  #defaultHash;

  /** @type {ColorChoice} The `--tty-color` choice. */
  #color;

  /**
   * @type {?PaletteOverride} The `--tty-color-palette` overrides, or
   * `null`.
   */
  #colorPalette;

  /**
   * @type {string} The `--tty-color-mode` value: `light`, `dark`, or `auto`.
   */
  #colorMode;

  /**
   * @type {?number} The `--tty-width` value, a positive integer, or `null` for
   * the terminal's width (else the renderer's default).
   */
  #width;

  /**
   * Constructs an instance.
   *
   * @param {object} parts The parts, as named by the getters: `readFormat`,
   *   `writeFormat`, `read`, `readFrom`, `values` (or `null`), `expression`,
   *   and optionally `defaultHash` (the language's default when absent),
   *   `color` (`auto` at the detected depth when absent), `colorPalette`
   *   (`null`, no overrides, when absent), `colorMode` (`auto` when
   *   absent), and `width` (`null`, the terminal's, when absent).
   */
  constructor(parts) {
    const {
      readFormat, writeFormat, read, readFrom, values, expression,
      defaultHash  = BaseFabricValue.DEFAULT_HASH_ALGORITHM,
      color        = ColorChoice.DEFAULT,
      colorPalette = null,
      colorMode    = ColorMode.AUTO,
      width        = null
    } = parts;

    for (const [name, value] of [
      ['readFormat', readFormat], ['read', read], ['expression', expression]
    ]) {
      if (typeof value !== 'string') {
        throw FabrivalArgumentError.mustBe(name, 'string');
      }
    }

    if (!(writeFormat instanceof WriteFormat)) {
      throw FabrivalArgumentError.mustBe('writeFormat', 'WriteFormat');
    } else if (!Options.READ_MODES.includes(read)) {
      throw FabrivalArgumentError.mustBeOneOf('read', Options.READ_MODES);
    } else if (!Options.#isStringArray(readFrom)) {
      throw FabrivalArgumentError.mustBe('readFrom', 'Array<string>');
    } else if ((values !== null) && !Options.#isStringArray(values)) {
      throw FabrivalArgumentError.mustBeOneOf('values', ['Array<string>', 'null']);
    } else if (typeof defaultHash !== 'string') {
      throw FabrivalArgumentError.mustBe('defaultHash', 'string');
    } else if (!(color instanceof ColorChoice)) {
      throw FabrivalArgumentError.mustBe('color', 'ColorChoice');
    } else if ((colorPalette !== null)
        && !(colorPalette instanceof PaletteOverride)) {
      throw FabrivalArgumentError.mustBeOneOf(
        'colorPalette', ['PaletteOverride', 'null']);
    } else if ((width !== null) && (!Number.isInteger(width) || (width < 1))) {
      throw FabrivalArgumentError.mustBeOneOf(
        'width', ['positive integer', 'null']);
    } else if (!ColorMode.OPTION_VALUES.includes(colorMode)) {
      throw FabrivalArgumentError.mustBeOneOf(
        'colorMode', ColorMode.OPTION_VALUES);
    }

    this.#readFormat   = readFormat;
    this.#writeFormat  = writeFormat;
    this.#read         = read;
    this.#readFrom     = Object.freeze([...readFrom]);
    this.#values       = (values === null) ? null : Object.freeze([...values]);
    this.#expression   = expression;
    this.#defaultHash  = defaultHash;
    this.#color        = color;
    this.#colorPalette = colorPalette;
    this.#colorMode    = colorMode;
    this.#width        = width;
    Object.freeze(this);
  }

  /** @returns {ColorChoice} The `--tty-color` choice. */
  get color() {
    return this.#color;
  }

  /**
   * @returns {string} The `--tty-color-mode` value: `light`, `dark`, or
   * `auto`.
   */
  get colorMode() {
    return this.#colorMode;
  }

  /**
   * @returns {?PaletteOverride} The `--tty-color-palette` overrides, or
   * `null`.
   */
  get colorPalette() {
    return this.#colorPalette;
  }

  /**
   * @returns {?number} The `--tty-width` value, a positive integer, or `null`
   * for the terminal's width (else the renderer's default).
   */
  get width() {
    return this.#width;
  }

  /** @returns {string} The default hash algorithm name. */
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

  /** @returns {WriteFormat} The output format. */
  get writeFormat() {
    return this.#writeFormat;
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} The read modes: a series of values, exactly
   * one value, the whole input as one string value, or nothing at all (the
   * expression is evaluated once, with no `value`).
   */
  static READ_MODES = Object.freeze([
    'value-stream', 'one-value', 'one-literal-string', 'nothing'
  ]);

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
