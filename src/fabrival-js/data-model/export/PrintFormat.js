import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { PrintStyle } from '#x/PrintStyle';

/**
 * How a value is printed, per the manual's page on streams: a format, a
 * layout, whether the output has the format's prefix, and how it is styled,
 * if it is. This is what the options record of a stream's `printValue()`
 * comes to, and what the `--write-format` option of `fvi` says in its own
 * way (and, for the style, its `--tty-` options). The formats are `fval1`,
 * `fvj1`, `json`, `jsonc`, and `debug`; `fvj1` has no layout (it is neither
 * indented nor prefixed), and neither `json` nor `debug` is prefixed.
 */
export class PrintFormat {
  /** @type {string} The format, one of {@link PrintFormat.FORMATS}. */
  #format;

  /**
   * @type {boolean} Whether the layout is the indented one (else the compact
   * one). Always `false` for `fvj1`, which has one form.
   */
  #indented;

  /** @type {boolean} Whether the output has the format's prefix. */
  #prefixed;

  /** @type {?PrintStyle} How the output is styled, or `null` for plain. */
  #style;

  /**
   * Constructs an instance.
   *
   * @param {string} format The format, one of {@link PrintFormat.FORMATS}.
   * @param {boolean} indented Whether the layout is the indented one.
   * @param {boolean} prefixed Whether the output has the format's prefix.
   * @param {?PrintStyle} [style] How the output is styled, or `null` for
   *   plain text.
   */
  constructor(format, indented, prefixed, style = null) {
    if (!PrintFormat.FORMATS.includes(format)) {
      throw FabrivalArgumentError.mustBeOneOf('format', PrintFormat.FORMATS);
    } else if (typeof indented !== 'boolean') {
      throw FabrivalArgumentError.mustBe('indented', 'boolean');
    } else if (typeof prefixed !== 'boolean') {
      throw FabrivalArgumentError.mustBe('prefixed', 'boolean');
    } else if ((format === PrintFormat.FVJ1) && indented) {
      throw FabrivalArgumentError.mustBe(
        'indented', 'false, for format `fvj1`');
    } else if (prefixed && !PrintFormat.#takesPrefix(format)) {
      throw FabrivalArgumentError.mustBe(
        'prefixed', `false, for format \`${format}\``);
    } else if ((style !== null) && !(style instanceof PrintStyle)) {
      throw FabrivalArgumentError.mustBeOneOf('style', ['PrintStyle', 'null']);
    }

    this.#format   = format;
    this.#indented = indented;
    this.#prefixed = prefixed;
    this.#style    = style;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The format. */
  get format() {
    return this.#format;
  }

  /** @returns {boolean} Whether the layout is the indented one. */
  get indented() {
    return this.#indented;
  }

  /** @returns {boolean} Whether the output has the format's prefix. */
  get prefixed() {
    return this.#prefixed;
  }

  /**
   * @returns {?PrintStyle} How the output is styled, or `null` for plain
   * text.
   */
  get style() {
    return this.#style;
  }

  //
  // Static members
  //

  /** @type {string} Format: the value syntax, FVAL1. */
  static FVAL1 = 'fval1';

  /** @type {string} Format: the FVJ1 encoding. */
  static FVJ1 = 'fvj1';

  /** @type {string} Format: JSON. */
  static JSON = 'json';

  /** @type {string} Format: JSON with comments. */
  static JSONC = 'jsonc';

  /** @type {string} Format: the `debug` form, which never fails. */
  static DEBUG = 'debug';

  /** @type {ReadonlyArray<string>} The formats. */
  static FORMATS = Object.freeze([
    PrintFormat.FVAL1, PrintFormat.FVJ1, PrintFormat.JSON, PrintFormat.JSONC,
    PrintFormat.DEBUG
  ]);

  /** @type {string} Layout: the compact one. */
  static COMPACT = 'compact';

  /**
   * @type {string} Layout: the simple indented one. The name is that of the
   * `simple-indented` variant of `fvi`'s `--write-format`, in camel case, as
   * every name here which has such a counterpart is.
   */
  static SIMPLE_INDENTED = 'simpleIndented';

  /** @type {ReadonlyArray<string>} The layouts. */
  static LAYOUTS =
    Object.freeze([PrintFormat.COMPACT, PrintFormat.SIMPLE_INDENTED]);

  /** @type {string} Options key: the format, a symbol. */
  static KEY_FORMAT = 'format';

  /** @type {string} Options key: the layout, a symbol. */
  static KEY_LAYOUT = 'layout';

  /** @type {string} Options key: whether to write the prefix, a boolean. */
  static KEY_PREFIXED = 'prefixed';

  /**
   * @type {PrintFormat} What `printValue()` prints in when it is given no
   * options: the `debug` form, indented.
   */
  static DEFAULT = new PrintFormat(PrintFormat.DEBUG, true, false);

  /**
   * Makes an instance from the options record of a stream's `printValue()`,
   * as the manual's page on streams defines it. Every key is optional: with
   * no `format`, the format is `debug`; with no `layout`, the layout is the
   * indented one (and `fvj1` has none); with no `prefixed`, there is no
   * prefix; and with no `color`, or with `color: null`, the output is plain.
   * The other style options (`colorMode`, `colorPalette`, `width`) are
   * options of the color: with no `color` key at all, each is an error,
   * and with `color: null` each is checked for its type and not used. What
   * a style option's value names (a depth, a mode, a palette, a width in
   * range) is checked where the value is rendered: see {@link PrintStyle}.
   *
   * @param {BaseFabricValue} options The options, a `record` value.
   * @returns {PrintFormat} The format.
   * @throws {FabrivalRuntimeError} Thrown if the record has a key which is
   *   not an option, an option of the wrong type, a name which is not a
   *   format or a layout, an option the format does not take, or a style
   *   option with no `color`.
   */
  static fromOptions(options) {
    BaseFabricValue.mustBeValue(options);

    if (options.typeName !== 'record') {
      throw FabrivalArgumentError.mustBe('options', 'record value');
    }

    let format   = PrintFormat.DEFAULT.format;
    let layout   = null;
    let prefixed = false;

    // The style options, as given: `undefined` for a key the record lacks.
    /** @type {string|null|undefined} */
    let depth;
    /** @type {string|undefined} */
    let mode;
    /** @type {BaseFabricValue|undefined} */
    let palette;
    /** @type {number|undefined} */
    let width;

    const entries = /** @type {Iterable<[string, *]>} */ (
      /** @type {*} */ (options).entries());

    for (const [key, value] of entries) {
      switch (key) {
        case PrintFormat.KEY_FORMAT: {
          format = PrintFormat.#symbolOption(key, value);

          if (!PrintFormat.FORMATS.includes(format)) {
            throw FabrivalRuntimeError.unknownPrintFormat(format);
          }

          break;
        }

        case PrintFormat.KEY_LAYOUT: {
          layout = PrintFormat.#symbolOption(key, value);

          if (!PrintFormat.LAYOUTS.includes(layout)) {
            throw FabrivalRuntimeError.unknownPrintLayout(layout);
          }

          break;
        }

        case PrintFormat.KEY_PREFIXED: {
          if (value.typeName !== 'boolean') {
            throw FabrivalRuntimeError.printOptionType(
              key, ['boolean'], value.typeName);
          }

          prefixed = value.value;
          break;
        }

        case PrintStyle.KEY_COLOR: {
          depth = (value.typeName === 'null')
            ? null
            : PrintFormat.#symbolOption(key, value, ['symbol', 'null']);
          break;
        }

        case PrintStyle.KEY_COLOR_MODE: {
          mode = PrintFormat.#symbolOption(key, value);
          break;
        }

        case PrintStyle.KEY_COLOR_PALETTE: {
          if (value.typeName !== 'record') {
            throw FabrivalRuntimeError.printOptionType(
              key, ['record'], value.typeName);
          }

          palette = value;
          break;
        }

        case PrintStyle.KEY_WIDTH: {
          width = PrintFormat.#widthOption(key, value);
          break;
        }

        default: {
          throw FabrivalRuntimeError.unknownPrintOption(key);
        }
      }
    }

    if (depth === undefined) {
      // A style option says how the color is done, so that one with no
      // `color` at all is a mistake, which we report (where `color: null`
      // is a program saying that this time there is none).
      let stray = null;

      if (mode !== undefined) {
        stray = PrintStyle.KEY_COLOR_MODE;
      } else if (palette !== undefined) {
        stray = PrintStyle.KEY_COLOR_PALETTE;
      } else if (width !== undefined) {
        stray = PrintStyle.KEY_WIDTH;
      }

      if (stray !== null) {
        throw FabrivalRuntimeError.printOptionNeedsOption(
          stray, PrintStyle.KEY_COLOR);
      }
    }

    if ((format === PrintFormat.FVJ1) && (layout !== null)) {
      throw FabrivalRuntimeError.printOptionNotForFormat(
        PrintFormat.KEY_LAYOUT, format);
    } else if (prefixed && !PrintFormat.#takesPrefix(format)) {
      throw FabrivalRuntimeError.printOptionNotForFormat(
        PrintFormat.KEY_PREFIXED, format);
    }

    const indented = (format !== PrintFormat.FVJ1)
      && (layout !== PrintFormat.COMPACT);
    const style    = ((depth === undefined) || (depth === null))
      ? null
      : new PrintStyle(depth, mode, palette ?? null, width);

    return new PrintFormat(format, indented, prefixed, style);
  }

  /**
   * Gets the name which an option gives as a symbol.
   *
   * @param {string} key The option's key.
   * @param {*} value The option's value.
   * @param {Array<string>} [typeNames] The types the option takes, for the
   *   error.
   * @returns {string} The symbol's string.
   * @throws {FabrivalRuntimeError} Thrown if the value is not a symbol.
   */
  static #symbolOption(key, value, typeNames = ['symbol']) {
    if (value.typeName !== 'symbol') {
      throw FabrivalRuntimeError.printOptionType(
        key, typeNames, value.typeName);
    }

    return value.string;
  }

  /**
   * Gets the width which the `width` option gives: an `int` as a number
   * (whatever its size: its range is the renderer's to check), or the
   * symbol {@link PrintStyle.NO_WIDTH_NAME} as
   * {@link PrintStyle.UNLIMITED_WIDTH}.
   *
   * @param {string} key The option's key.
   * @param {*} value The option's value.
   * @returns {number} The width.
   * @throws {FabrivalRuntimeError} Thrown if the value is neither.
   */
  static #widthOption(key, value) {
    switch (value.typeName) {
      case 'int': {
        // An `int` too large to be a finite number is far out of range all
        // the same, and must not read as `Infinity`, which is no limit.
        const width = Number(value.value);

        return Math.min(Math.max(width, -Number.MAX_VALUE), Number.MAX_VALUE);
      }

      case 'symbol': {
        if (value.string !== PrintStyle.NO_WIDTH_NAME) {
          throw FabrivalRuntimeError.unknownPrintWidth(value.string);
        }

        return PrintStyle.UNLIMITED_WIDTH;
      }

      default: {
        throw FabrivalRuntimeError.printOptionType(
          key, ['int', 'symbol'], value.typeName);
      }
    }
  }

  /**
   * Indicates whether a format has a prefix to write: `fval1` (`fval1:`
   * before each value) and `jsonc` (the JSONC prefix, on a line before each
   * value) do.
   *
   * @param {string} format The format.
   * @returns {boolean} `true` iff it does.
   */
  static #takesPrefix(format) {
    return (format === PrintFormat.FVAL1) || (format === PrintFormat.JSONC);
  }

  static {
    Object.freeze(this);
  }
}
