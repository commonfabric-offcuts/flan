import {
  AnsiRenderer, BaseFabricValue, FabrivalArgumentError
} from '@this/fabrival';

import { ArgFormat } from '#p/ArgFormat';
import { AtomicWrites } from '#p/AtomicWrites';
import { ColorChoice } from '#p/ColorChoice';
import { ColorMode } from '#p/ColorMode';
import { ReadFormat } from '#p/ReadFormat';
import { WriteFormat } from '#p/WriteFormat';
import { PaletteOverride } from '#x/PaletteOverride';

/**
 * The parsed `fvi` command line, with defaults applied: which formats to read
 * and write (and how to read, which is part of the read format), whether to
 * read at all, where to read from, the expression list to evaluate (and the
 * file it was loaded from, if it was), the arguments after it and how they
 * become values, where the results are written and whether each is written
 * whole or as it is made, and how to color the output.
 */
export class Options {
  /** @type {ReadFormat} The input format, including how to read. */
  #readFormat;

  /** @type {WriteFormat} The output format. */
  #writeFormat;

  /** @type {AtomicWrites} The `--atomic-writes` choice. */
  #atomicWrites;

  /**
   * @type {string} Where the results are written: the `--write-to` or
   * `--append-to` path, `-` for stdout.
   */
  #outputPath;

  /**
   * @type {boolean} Whether the results are appended to the file at
   * {@link #outputPath} (`--append-to`), rather than written to it emptied.
   */
  #appendOutput;

  /**
   * @type {boolean} Whether to read no input at all (`--no-read`): the
   * expression list is then evaluated once, in an empty environment.
   */
  #noRead;

  /** @type {ReadonlyArray<string>} The `--read-from` paths, in order. */
  #readFrom;

  /** @type {?ReadonlyArray<string>} The `--read-value` texts, or `null`. */
  #values;

  /**
   * @type {string} The expression text: the expression argument, or the
   * contents of the {@link #loadFrom} file.
   */
  #expression;

  /**
   * @type {?string} The `--load-from` path the expression text was loaded
   * from, which names it in error locations, or `null` if it was given
   * inline.
   */
  #loadFrom;

  /**
   * @type {string} The `--arg-format` value: how each of `args` is
   * translated into a value.
   */
  #argFormat;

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
   * @type {?number} The `--tty-width` value: an integer from
   * {@link Options.MIN_WIDTH} through {@link Options.MAX_WIDTH},
   * {@link Options.UNLIMITED_WIDTH} for `none`, or `null` when the option is
   * not given.
   */
  #width;

  /**
   * Constructs an instance.
   *
   * @param {object} parts The parts, as named by the getters: `readFormat`,
   *   `writeFormat`, `readFrom`, `values` (or `null`), `expression`, and
   *   optionally `loadFrom` (`null` when absent), `args` (empty when
   *   absent), `argFormat` (`string` when absent), `noRead` (`false` when
   *   absent), `defaultHash` (Flan's default when absent), `atomicWrites`
   *   (`auto` when absent), `outputPath` (`-` when absent), `appendOutput`
   *   (`false` when absent),
   *   `color` (`auto` at the detected depth when absent), `colorPalette`
   *   (`null`, no overrides, when absent), `colorMode` (`auto` when
   *   absent), and `width` (`null`, not given, when absent).
   */
  constructor(parts) {
    const {
      readFormat, writeFormat, readFrom, values, expression,
      loadFrom     = null,
      args         = [],
      argFormat   = ArgFormat.DEFAULT,
      noRead       = false,
      defaultHash  = BaseFabricValue.DEFAULT_HASH_ALGORITHM,
      atomicWrites = AtomicWrites.DEFAULT,
      outputPath   = '-',
      appendOutput = false,
      color        = ColorChoice.DEFAULT,
      colorPalette = null,
      colorMode    = ColorMode.AUTO,
      width        = null
    } = parts;

    if (typeof expression !== 'string') {
      throw FabrivalArgumentError.mustBe('expression', 'string');
    } else if ((loadFrom !== null) && (typeof loadFrom !== 'string')) {
      throw FabrivalArgumentError.mustBeOneOf('loadFrom', ['string', 'null']);
    } else if (!(readFormat instanceof ReadFormat)) {
      throw FabrivalArgumentError.mustBe('readFormat', 'ReadFormat');
    } else if (!(writeFormat instanceof WriteFormat)) {
      throw FabrivalArgumentError.mustBe('writeFormat', 'WriteFormat');
    } else if (!Options.#isStringArray(args)) {
      throw FabrivalArgumentError.mustBe('args', 'Array<string>');
    } else if (!ArgFormat.FORMATS.includes(argFormat)) {
      throw FabrivalArgumentError.mustBeOneOf('argFormat', ArgFormat.FORMATS);
    } else if (typeof noRead !== 'boolean') {
      throw FabrivalArgumentError.mustBe('noRead', 'boolean');
    } else if (!Options.#isStringArray(readFrom)) {
      throw FabrivalArgumentError.mustBe('readFrom', 'Array<string>');
    } else if ((values !== null) && !Options.#isStringArray(values)) {
      throw FabrivalArgumentError.mustBeOneOf('values', ['Array<string>', 'null']);
    } else if (typeof defaultHash !== 'string') {
      throw FabrivalArgumentError.mustBe('defaultHash', 'string');
    } else if (!(atomicWrites instanceof AtomicWrites)) {
      throw FabrivalArgumentError.mustBe('atomicWrites', 'AtomicWrites');
    } else if (typeof outputPath !== 'string') {
      throw FabrivalArgumentError.mustBe('outputPath', 'string');
    } else if (typeof appendOutput !== 'boolean') {
      throw FabrivalArgumentError.mustBe('appendOutput', 'boolean');
    } else if (!(color instanceof ColorChoice)) {
      throw FabrivalArgumentError.mustBe('color', 'ColorChoice');
    } else if ((colorPalette !== null)
        && !(colorPalette instanceof PaletteOverride)) {
      throw FabrivalArgumentError.mustBeOneOf(
        'colorPalette', ['PaletteOverride', 'null']);
    } else if ((width !== null) && (width !== Options.UNLIMITED_WIDTH)
        && !Options.isWidthInRange(width)) {
      throw FabrivalArgumentError.mustBeOneOf('width', [
        `integer from ${Options.MIN_WIDTH} through ${Options.MAX_WIDTH}`,
        'Infinity', 'null'
      ]);
    } else if (!ColorMode.OPTION_VALUES.includes(colorMode)) {
      throw FabrivalArgumentError.mustBeOneOf(
        'colorMode', ColorMode.OPTION_VALUES);
    }

    this.#readFormat   = readFormat;
    this.#writeFormat  = writeFormat;
    this.#atomicWrites = atomicWrites;
    this.#outputPath   = outputPath;
    this.#appendOutput = appendOutput;
    this.#noRead       = noRead;
    this.#readFrom     = Object.freeze([...readFrom]);
    this.#values       = (values === null) ? null : Object.freeze([...values]);
    this.#expression   = expression;
    this.#loadFrom     = loadFrom;
    this.#args         = Object.freeze([...args]);
    this.#argFormat   = argFormat;
    this.#defaultHash  = defaultHash;
    this.#color        = color;
    this.#colorPalette = colorPalette;
    this.#colorMode    = colorMode;
    this.#width        = width;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {ReadonlyArray<string>} The arguments after the expression, as
   * given.
   */
  get args() {
    return this.#args;
  }

  /**
   * @returns {string} The `--arg-format` value: how each of `args` is
   * translated into a value, one of {@link ArgFormat.FORMATS}.
   */
  get argFormat() {
    return this.#argFormat;
  }

  /**
   * @returns {boolean} Whether the results are appended to the file at
   * {@link #outputPath} (`--append-to`), rather than written to it emptied.
   */
  get appendOutput() {
    return this.#appendOutput;
  }

  /** @returns {AtomicWrites} The `--atomic-writes` choice. */
  get atomicWrites() {
    return this.#atomicWrites;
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
   * @returns {?number} The `--tty-width` value: an integer from
   * {@link Options.MIN_WIDTH} through {@link Options.MAX_WIDTH},
   * {@link Options.UNLIMITED_WIDTH} for `none`, or `null` when the option is
   * not given.
   */
  get width() {
    return this.#width;
  }

  /** @returns {string} The default hash algorithm name. */
  get defaultHash() {
    return this.#defaultHash;
  }

  /**
   * @returns {string} The expression text: the expression argument, or the
   * contents of the {@link #loadFrom} file.
   */
  get expression() {
    return this.#expression;
  }

  /**
   * @returns {?string} The `--load-from` path the expression text was loaded
   * from, which names it in error locations, or `null` if it was given
   * inline.
   */
  get loadFrom() {
    return this.#loadFrom;
  }

  /** @returns {boolean} Whether to read no input at all. */
  get noRead() {
    return this.#noRead;
  }

  /**
   * @returns {string} Where the results are written: the `--write-to` or
   * `--append-to` path, `-` for stdout.
   */
  get outputPath() {
    return this.#outputPath;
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
   * @returns {?ReadonlyArray<string>} The `--read-value` texts, in order, or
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
   * @type {number} The widest output width which is a number of columns: the
   * most `--tty-width` accepts as one, and what a wider terminal is taken to
   * be.
   */
  static MAX_WIDTH = 1_000_000;

  /**
   * @type {number} The narrowest output width, in columns: the least
   * `--tty-width` accepts, and what a narrower terminal is taken to be.
   */
  static MIN_WIDTH = 50;

  /**
   * @type {number} The output width `--tty-width=none` gives, which is no
   * limit: the renderer's `AnsiRenderer.UNLIMITED_WIDTH`.
   */
  static UNLIMITED_WIDTH = AnsiRenderer.UNLIMITED_WIDTH;

  /**
   * Clamps a terminal's column count to the output width range,
   * {@link Options.MIN_WIDTH} through {@link Options.MAX_WIDTH}.
   *
   * @param {number} columns The column count, a positive integer.
   * @returns {number} The clamped width.
   */
  static clampWidth(columns) {
    return Math.min(Math.max(columns, Options.MIN_WIDTH), Options.MAX_WIDTH);
  }

  /**
   * Indicates whether the given thing is an output width in range: an
   * integer from {@link Options.MIN_WIDTH} through {@link Options.MAX_WIDTH}.
   *
   * @param {*} value The thing in question.
   * @returns {boolean} `true` iff it is.
   */
  static isWidthInRange(value) {
    return Number.isInteger(value)
      && (value >= Options.MIN_WIDTH) && (value <= Options.MAX_WIDTH);
  }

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
