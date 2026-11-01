import { BaseFabricValue, FabrivalArgumentError } from '@this/fabrival';

import { ArgsFormat } from '#p/ArgsFormat';
import { ColorChoice } from '#p/ColorChoice';
import { ColorMode } from '#p/ColorMode';
import { ReadFormat } from '#p/ReadFormat';
import { WriteFormat } from '#p/WriteFormat';
import { PaletteOverride } from '#x/PaletteOverride';

/**
 * The parsed `fvi` command line, with defaults applied: which formats to read
 * and write (and how to read, which is part of the read format), whether to
 * read at all, where to read from, the expression to evaluate, the arguments
 * after it and how they become values, and how to color the output.
 */
export class Options {
  /** @type {ReadFormat} The input format, including how to read. */
  #readFormat;

  /** @type {WriteFormat} The output format. */
  #writeFormat;

  /**
   * @type {boolean} Whether to read no input at all (`--no-read`): the
   * expression list is then evaluated once, in an empty environment.
   */
  #noRead;

  /** @type {ReadonlyArray<string>} The `--read-from` paths, in order. */
  #readFrom;

  /** @type {?ReadonlyArray<string>} The `--value` texts, or `null`. */
  #values;

  /** @type {string} The expression text. */
  #expression;

  /**
   * @type {string} The `--args-format` value: how each of `args` is
   * translated into a value.
   */
  #argsFormat;

  /**
   * @type {ReadonlyArray<string>} The arguments after the expression, as
   * given.
   */
  #args;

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
   *   `writeFormat`, `readFrom`, `values` (or `null`), `expression`, and
   *   optionally `args` (empty when absent), `argsFormat` (`string` when
   *   absent), `noRead` (`false` when absent), `defaultHash` (the
   *   language's default when absent),
   *   `color` (`auto` at the detected depth when absent), `colorPalette`
   *   (`null`, no overrides, when absent), `colorMode` (`auto` when
   *   absent), and `width` (`null`, the terminal's, when absent).
   */
  constructor(parts) {
    const {
      readFormat, writeFormat, readFrom, values, expression,
      args         = [],
      argsFormat   = ArgsFormat.DEFAULT,
      noRead       = false,
      defaultHash  = BaseFabricValue.DEFAULT_HASH_ALGORITHM,
      color        = ColorChoice.DEFAULT,
      colorPalette = null,
      colorMode    = ColorMode.AUTO,
      width        = null
    } = parts;

    if (typeof expression !== 'string') {
      throw FabrivalArgumentError.mustBe('expression', 'string');
    } else if (!(readFormat instanceof ReadFormat)) {
      throw FabrivalArgumentError.mustBe('readFormat', 'ReadFormat');
    } else if (!(writeFormat instanceof WriteFormat)) {
      throw FabrivalArgumentError.mustBe('writeFormat', 'WriteFormat');
    } else if (!Options.#isStringArray(args)) {
      throw FabrivalArgumentError.mustBe('args', 'Array<string>');
    } else if (!ArgsFormat.FORMATS.includes(argsFormat)) {
      throw FabrivalArgumentError.mustBeOneOf('argsFormat', ArgsFormat.FORMATS);
    } else if (typeof noRead !== 'boolean') {
      throw FabrivalArgumentError.mustBe('noRead', 'boolean');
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
    this.#noRead       = noRead;
    this.#readFrom     = Object.freeze([...readFrom]);
    this.#values       = (values === null) ? null : Object.freeze([...values]);
    this.#expression   = expression;
    this.#args         = Object.freeze([...args]);
    this.#argsFormat   = argsFormat;
    this.#defaultHash  = defaultHash;
    this.#color        = color;
    this.#colorPalette = colorPalette;
    this.#colorMode    = colorMode;
    this.#width        = width;
    Object.freeze(this);
  }

  /**
   * @returns {ReadonlyArray<string>} The arguments after the expression, as
   * given.
   */
  get args() {
    return this.#args;
  }

  /**
   * @returns {string} The `--args-format` value: how each of `args` is
   * translated into a value, one of {@link ArgsFormat.FORMATS}.
   */
  get argsFormat() {
    return this.#argsFormat;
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

  /** @returns {boolean} Whether to read no input at all. */
  get noRead() {
    return this.#noRead;
  }

  /** @returns {ReadFormat} The input format, including how to read. */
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
