import { DebugStringifier } from '@this/codec-debug';
import { CutLimits } from '@this/codec-fval1';
import { BaseFabricValue } from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { IdentifierUtil } from '@this/text-syntax';

import { PrintStyle } from '#x/PrintStyle';

/**
 * How a value is printed, per the manual's page on `core:dataFormats` ("The
 * print keyword arguments"): a format, a layout (and, for the indented one, the
 * number of spaces per level), whether the output has the format's prefix, the
 * width it is laid out to, if any, how it is styled, if it is, and whether its
 * text is written as it is made. Both the options record of a data format's
 * `write()` and the `--write-format` option of `fvi` are converted to one of
 * these. The formats are `fval1`, `fvj1`, `json`, `jsonc`, and `debug`; `fvj1`
 * has no layout (it is neither indented nor prefixed), and neither `json` nor
 * `debug` is prefixed.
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

  /**
   * @type {number} The number of spaces per level of the indented layout.
   * It means nothing for the compact one.
   */
  #indent;

  /**
   * @type {CutLimits} The limits past which the `debug` format cuts its text
   * short. They mean nothing for the other formats.
   */
  #limits;

  /** @type {?PrintStyle} How the output is styled, or `null` for plain. */
  #style;

  /**
   * @type {number|bigint} The output width the text is laid out to: a
   * number of columns, or {@link PrintFormat.UNLIMITED_WIDTH}; or, as the
   * options gave it, an integer which is not a number of columns, which a
   * renderer reports (see {@link PrintFormat.widthOption}).
   */
  #width;

  /**
   * @type {boolean} Whether the text is written as it is made (else it is
   * made whole, and then written).
   */
  #incrementalWrites;

  /**
   * @type {ReadonlyArray<string>} The style options the options record did
   * not give ({@link PrintStyle.KEY_PALETTE}, {@link PrintFormat.KEY_WIDTH}),
   * which a host may fill in ({@link #withDefaults}).
   */
  #unspecified;

  /**
   * @type {boolean} Whether the `debug` format shows an object's state (a
   * user-defined class's object's instance variables): a host's own
   * rendering of results may ({@link #withState}); what a program writes
   * does not.
   */
  #showsState;

  /**
   * Constructs an instance.
   *
   * @param {string} format The format, one of {@link PrintFormat.FORMATS}.
   * @param {boolean} indented Whether the layout is the indented one.
   * @param {boolean} prefixed Whether the output has the format's prefix.
   * @param {?PrintStyle} [style] How the output is styled, or `null` for
   *   plain text.
   * @param {number|bigint} [width] The output width the text is laid out
   *   to: an integer, a `number` or (for one past the safe integers) a
   *   `bigint`, or {@link PrintFormat.UNLIMITED_WIDTH} for no layout.
   * @param {boolean} [incrementalWrites] Whether the text is written as it
   *   is made.
   * @param {ReadonlyArray<string>} [unspecified] The style options which the
   *   options did not give, of {@link PrintStyle.KEY_PALETTE} and
   *   {@link PrintFormat.KEY_WIDTH}, which a host may fill in
   *   ({@link #withDefaults}).
   * @param {number} [indent] The number of spaces per level of the indented
   *   layout, {@link PrintFormat.MIN_INDENT} through
   *   {@link PrintFormat.MAX_INDENT}.
   * @param {boolean} [showsState] Whether the `debug` format shows an
   *   object's state: see {@link #withState}. Default `false`.
   * @param {?CutLimits} [limits] The limits past which the `debug` format cuts
   *   its text short, or `null`, the default, for the layout's default ones.
   */
  constructor(format, indented, prefixed, style = null,
      width = PrintFormat.UNLIMITED_WIDTH, incrementalWrites = false,
      unspecified = [], indent = PrintFormat.DEFAULT_INDENT,
      showsState = false, limits = null) {
    if (!PrintFormat.FORMATS.includes(format)) {
      throw FlanArgError.mustBeOneOf('format', PrintFormat.FORMATS);
    } else if (typeof indented !== 'boolean') {
      throw FlanArgError.mustBe('indented', 'boolean');
    } else if (typeof prefixed !== 'boolean') {
      throw FlanArgError.mustBe('prefixed', 'boolean');
    } else if ((format === PrintFormat.FVJ1) && indented) {
      throw FlanArgError.mustBe(
        'indented', 'false, for format `fvj1`');
    } else if (prefixed && !PrintFormat.#takesPrefix(format)) {
      throw FlanArgError.mustBe(
        'prefixed', `false, for format \`${format}\``);
    } else if ((style !== null) && !(style instanceof PrintStyle)) {
      throw FlanArgError.mustBeOneOf('style', ['PrintStyle', 'null']);
    } else if ((width !== PrintFormat.UNLIMITED_WIDTH)
        && !Number.isInteger(width) && (typeof width !== 'bigint')) {
      throw FlanArgError.mustBeOneOf('width', ['integer', 'Infinity']);
    } else if (typeof incrementalWrites !== 'boolean') {
      throw FlanArgError.mustBe('incrementalWrites', 'boolean');
    } else if (!Array.isArray(unspecified)
        || !unspecified.every((k) => PrintFormat.#STYLE_KEYS.includes(k))) {
      throw FlanArgError.mustBe(
        'unspecified', 'array of style option keys');
    } else if (!(Number.isSafeInteger(indent)
        && (indent >= PrintFormat.MIN_INDENT)
        && (indent <= PrintFormat.MAX_INDENT))) {
      throw FlanArgError.mustBe('indent', 'integer in range');
    } else if (typeof showsState !== 'boolean') {
      throw FlanArgError.mustBe('showsState', 'boolean');
    } else if ((limits !== null) && !(limits instanceof CutLimits)) {
      throw FlanArgError.mustBeOneOf('limits', ['CutLimits', 'null']);
    }

    this.#format   = format;
    this.#indented = indented;
    this.#prefixed = prefixed;
    this.#style    = style;
    this.#width    = width;
    this.#indent   = indent;

    this.#showsState        = showsState;
    this.#limits            = limits
      ?? PrintFormat.#defaultLimitsOf(indented);

    this.#incrementalWrites = incrementalWrites;
    this.#unspecified       = Object.freeze([...unspecified]);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The format. */
  get format() {
    return this.#format;
  }

  /**
   * @returns {boolean} Whether the text is written as it is made (else it is
   * made whole, and then written).
   */
  get incrementalWrites() {
    return this.#incrementalWrites;
  }

  /**
   * @returns {number} The number of spaces per level of the indented
   * layout.
   */
  get indent() {
    return this.#indent;
  }

  /** @returns {boolean} Whether the layout is the indented one. */
  get indented() {
    return this.#indented;
  }

  /**
   * @returns {CutLimits} The limits past which the `debug` format cuts its text
   * short.
   */
  get limits() {
    return this.#limits;
  }

  /** @returns {boolean} Whether the output has the format's prefix. */
  get prefixed() {
    return this.#prefixed;
  }

  /**
   * @returns {boolean} Whether the `debug` format shows an object's state:
   * see {@link #withState}.
   */
  get showsState() {
    return this.#showsState;
  }

  /**
   * @returns {?PrintStyle} How the output is styled, or `null` for plain
   * text.
   */
  get style() {
    return this.#style;
  }

  /**
   * @returns {ReadonlyArray<string>} The style options the options did not
   * give, of {@link PrintStyle.KEY_PALETTE} and {@link PrintFormat.KEY_WIDTH}.
   */
  get unspecified() {
    return this.#unspecified;
  }

  /**
   * @returns {number|bigint} The output width the text is laid out to: a
   * number of columns, or {@link PrintFormat.UNLIMITED_WIDTH}; or, as the
   * options gave it, an integer which is not a number of columns.
   */
  get width() {
    return this.#width;
  }

  /**
   * Tells whether this format is the same as another in every part: the
   * format, the layout and its indentation, the prefix, the width, the
   * writing as made, the state shown, the limits past which the text is cut
   * short, and the style options not given, and
   * either no style for both or a style of the very same palette record
   * for both (two palettes which are only equal count as different). Two
   * such formats print alike, so that a printer made for one serves the
   * other.
   *
   * @param {PrintFormat} other The other format.
   * @returns {boolean} `true` iff the two are the same.
   */
  sameAs(other) {
    if (this === other) {
      return true;
    }

    const style            = this.#style;
    const otherStyle       = other.#style;
    const unspecified      = this.#unspecified;
    const otherUnspecified = other.#unspecified;

    return (this.#format === other.#format)
      && (this.#indented === other.#indented)
      && (this.#prefixed === other.#prefixed)
      && (this.#indent === other.#indent)
      && (this.#width === other.#width)
      && (this.#incrementalWrites === other.#incrementalWrites)
      && (this.#showsState === other.#showsState)
      && this.#limits.sameAs(other.#limits)
      && ((style === otherStyle)
        || ((style !== null) && (otherStyle !== null)
          && (style.palette === otherStyle.palette)))
      && (unspecified.length === otherUnspecified.length)
      && unspecified.every((k, i) => k === otherUnspecified[i]);
  }

  /**
   * Gets this format with a host's defaults filled in for the style options
   * the options did not give: the palette's style, and the width. What the
   * options gave stays as it is. This is how a host prints what a program
   * prints to a stream with the settings it worked out for that stream.
   * It returns this instance when nothing changes.
   *
   * @param {?PrintStyle} style The host's style, or `null` for plain.
   * @param {number|bigint} width The host's width: an integer, or
   *   {@link PrintFormat.UNLIMITED_WIDTH}.
   * @returns {PrintFormat} The format with the defaults filled in.
   */
  withDefaults(style, width) {
    const newStyle = this.#unspecified.includes(PrintStyle.KEY_PALETTE)
      ? style
      : this.#style;
    const newWidth = this.#unspecified.includes(PrintFormat.KEY_WIDTH)
      ? width
      : this.#width;

    if ((newStyle === this.#style) && (newWidth === this.#width)) {
      return this;
    }

    return new PrintFormat(this.#format, this.#indented, this.#prefixed,
      newStyle, newWidth, this.#incrementalWrites, [], this.#indent,
      this.#showsState, this.#limits);
  }

  /**
   * Gets this format showing, in the `debug` format, an object's state: the
   * instance variables of an object of a user-defined class, as
   * `#<class>(<sequence>) { <name>: <value>, ... }`. A host's own rendering
   * of results (the value `flan --eval` prints, what `fvi` writes) asks for
   * this, as tooling, and so does the capability a host may grant,
   * `debugger`; no option of a data format's `write` gives it, so what a
   * program writes with one shows an object as `#<class>(<sequence>)` only.
   *
   * @returns {PrintFormat} The format, showing state.
   */
  withState() {
    return this.#showsState
      ? this
      : new PrintFormat(this.#format, this.#indented, this.#prefixed,
        this.#style, this.#width, this.#incrementalWrites,
        [...this.#unspecified], this.#indent, true, this.#limits);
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

  /** @type {string} Format: the `debug` form, for any value. */
  static DEBUG = 'debug';

  /** @type {ReadonlyArray<string>} The formats. */
  static FORMATS = Object.freeze([
    PrintFormat.FVAL1, PrintFormat.FVJ1, PrintFormat.JSON, PrintFormat.JSONC,
    PrintFormat.DEBUG
  ]);

  /** @type {string} Layout: the compact one. */
  static COMPACT = 'compact';

  /**
   * @type {string} Layout: the indented one. The name is that of the
   * `indented` variant of `fvi`'s `--write-format`, in camel case, as
   * every name here which has such a counterpart is.
   */
  static INDENTED = 'indented';

  /** @type {ReadonlyArray<string>} The layouts. */
  static LAYOUTS =
    Object.freeze([PrintFormat.COMPACT, PrintFormat.INDENTED]);

  /** @type {string} Options key: the format, a symbol. */
  static KEY_FORMAT = 'format';

  /** @type {string} Options key: the layout, a symbol. */
  static KEY_LAYOUT = 'layout';

  /** @type {string} Options key: whether to write the prefix, a boolean. */
  static KEY_PREFIXED = 'prefixed';

  /**
   * @type {string} Options key: the number of spaces per level of the
   * indented layout, an `int`. The name is that of the `indent` variant of
   * `fvi`'s `--write-format`.
   */
  static KEY_INDENT = 'indent';

  /**
   * @type {number} The number of spaces per level of the indented layout
   * when the options do not give it.
   */
  static DEFAULT_INDENT = 2;

  /** @type {number} The least `indent` the options take. */
  static MIN_INDENT = 1;

  /** @type {number} The most `indent` the options take. */
  static MAX_INDENT = 16;

  /**
   * @type {string} Options key: whether to write the text as it is made, a
   * boolean. The name is that of `fvi`'s `--incremental-writes`, in camel
   * case.
   */
  static KEY_INCREMENTAL_WRITES = 'incrementalWrites';

  /**
   * @type {string} Options key: the output width, an `int` or the symbol
   * {@link PrintFormat.NO_WIDTH_NAME}.
   */
  static KEY_WIDTH = 'width';

  /**
   * @type {string} Options key: the most levels of nesting written, an `int` or
   * the symbol {@link PrintFormat.NO_LIMIT_NAME}.
   */
  static KEY_MAX_DEPTH = 'maxDepth';

  /**
   * @type {string} Options key: the most elements, entries, or arguments of a
   * container written, as {@link PrintFormat.KEY_MAX_DEPTH} is.
   */
  static KEY_MAX_ITEMS = 'maxItems';

  /**
   * @type {string} Options key: the most code points of a string, or bytes of a
   * `blob`, written, as {@link PrintFormat.KEY_MAX_DEPTH} is.
   */
  static KEY_MAX_LENGTH = 'maxLength';

  /**
   * @type {string} Options key: the most code points of the whole text, as
   * {@link PrintFormat.KEY_MAX_DEPTH} is.
   */
  static KEY_MAX_TEXT = 'maxText';

  /**
   * @type {string} Options key: the most lines of the whole text, as
   * {@link PrintFormat.KEY_MAX_DEPTH} is. It is for the indented layout alone.
   */
  static KEY_MAX_LINES = 'maxLines';

  /**
   * @type {ReadonlyArray<string>} The options keys of the limits past which the
   * `debug` format cuts its text short, which only it takes, in the order
   * `CutLimits` takes them.
   */
  static LIMIT_KEYS = Object.freeze([
    PrintFormat.KEY_MAX_DEPTH, PrintFormat.KEY_MAX_ITEMS,
    PrintFormat.KEY_MAX_LENGTH, PrintFormat.KEY_MAX_TEXT,
    PrintFormat.KEY_MAX_LINES
  ]);

  /** @type {string} The symbol which, as a limit, means that there is none. */
  static NO_LIMIT_NAME = 'none';

  /**
   * @type {number} The output width which means that there is no limit, and the
   * width when the options give none: `Infinity`, which is the renderer's value
   * for it (`AnsiRenderer.UNLIMITED_WIDTH`). At it, the text is not laid out.
   */
  static UNLIMITED_WIDTH = Infinity;

  /**
   * @type {string} The symbol which, as the `width` option, means no
   * limit.
   */
  static NO_WIDTH_NAME = 'none';

  /**
   * @type {ReadonlyArray<string>} The style option keys, which an instance
   * may record as not given.
   */
  static #STYLE_KEYS =
    Object.freeze([PrintStyle.KEY_PALETTE, PrintFormat.KEY_WIDTH]);

  /** @type {bigint} The least safe integer, `Number.MIN_SAFE_INTEGER`. */
  static #MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER);

  /** @type {bigint} The greatest safe integer, `Number.MAX_SAFE_INTEGER`. */
  static #MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

  /**
   * @type {PrintFormat} What `core.dataFormats.debug.write()` prints in when
   * it is given no options: the `debug` form, indented, with neither style
   * option given.
   */
  static DEFAULT = new PrintFormat(PrintFormat.DEBUG, true, false, null,
    PrintFormat.UNLIMITED_WIDTH, false,
    [PrintStyle.KEY_PALETTE, PrintFormat.KEY_WIDTH]);

  /**
   * Makes an instance from an options record: that of a data format's
   * `write()`, as the manual's page on data formats defines it, given the
   * format, which the record then may not name; or, with no format given,
   * a record which may name it, as the one made from `fvi`'s `--tty` and
   * `--write-format` options does. Every key is optional: with no `format`
   * (where it may be given), the format is `debug`; with no `layout`, the
   * layout is the indented one (and `fvj1` has none); with no `indent`, the
   * indented layout has {@link PrintFormat.DEFAULT_INDENT} spaces per level
   * (and `indent` is an error with the compact layout, and for `fvj1`, which
   * have no indentation); with no `prefixed`, there is no prefix (and only
   * `fval1` and `jsonc` take `prefixed`: for the others it is an error,
   * whatever its value, as `layout` is for `fvj1`); with no
   * `incrementalWrites`, the text is made whole and then written; with no
   * `width`, or with `width: @none`, the text is not laid out; with no
   * `maxDepth`, `maxItems`, `maxLength`, `maxText`, or `maxLines`, which only
   * `debug` takes (and the last, only with the indented layout), the text is
   * cut short past the layout's default limits, and with one which is `@none`,
   * it is not; and with no `palette`, the output is plain. With a `palette`,
   * the output is styled by it. What these values name (a well-formed palette,
   * a width in range) is checked where the value is rendered: see
   * {@link PrintStyle}.
   *
   * @param {BaseFabricValue} options The options, a `record` value.
   * @param {?string} format The format, one of {@link PrintFormat.FORMATS},
   *   which the options then may not name; or `null` for the options to name
   *   it.
   * @param {string} subject What the options are of, for errors (see
   *   `FlanRuntimeError.optionClass()`): `print`, or `keyword` for a data
   *   format's `write()`'s keyword arguments.
   * @returns {PrintFormat} The format.
   * @throws {FlanRuntimeError} Thrown if the record has a key which is
   *   not an option, an option of the wrong class, a name which is not a
   *   format or a layout, or an option the format does not take.
   */
  static fromOptions(options, format, subject) {
    BaseFabricValue.mustBeValue(options);

    if (options.typeName !== 'record') {
      throw FlanArgError.mustBe('options', 'record value');
    }

    const fixed  = format !== null;
    let   name   = format ?? PrintFormat.DEFAULT.format;
    let   layout = null;
    /** @type {?boolean} As given, or `null` if not. */
    let prefixed = null;
    /** @type {?number} As given, or `null` if not. */
    let indent = null;
    let incrementalWrites = false;
    /** @type {Map<string, number>} The limits, as given. */
    const limits = new Map();

    // As given: `undefined` for a key the record lacks.
    /** @type {BaseFabricValue|undefined} */
    let palette;
    /** @type {number|bigint|undefined} */
    let width;

    const entries = /** @type {Iterable<[string, *]>} */ (
      /** @type {*} */ (options).entries());

    for (const [key, value] of entries) {
      switch (key) {
        case PrintFormat.KEY_FORMAT: {
          if (fixed) {
            // The format is the data format whose `write()` was called.
            throw PrintFormat.#unknownOptions(options, fixed, subject);
          }

          name = PrintFormat.symbolOption(key, value, subject);

          if (!PrintFormat.FORMATS.includes(name)) {
            throw FlanRuntimeError.unknownPrintFormat(name);
          }

          break;
        }

        case PrintFormat.KEY_LAYOUT: {
          layout = PrintFormat.symbolOption(key, value, subject);

          if (!PrintFormat.LAYOUTS.includes(layout)) {
            throw FlanRuntimeError.unknownPrintLayout(layout);
          }

          break;
        }

        case PrintFormat.KEY_PREFIXED: {
          if (value.typeName !== 'boolean') {
            throw FlanRuntimeError.optionClass(
              key, ['Boolean'], value.className, subject);
          }

          prefixed = value.value;
          break;
        }

        case PrintFormat.KEY_INDENT: {
          indent = PrintFormat.#indentOption(key, value, subject);
          break;
        }

        case PrintFormat.KEY_INCREMENTAL_WRITES: {
          if (value.typeName !== 'boolean') {
            throw FlanRuntimeError.optionClass(
              key, ['Boolean'], value.className, subject);
          }

          incrementalWrites = value.value;
          break;
        }

        case PrintStyle.KEY_PALETTE: {
          if (value.typeName !== 'record') {
            throw FlanRuntimeError.optionClass(
              key, ['Record'], value.className, subject);
          }

          palette = value;
          break;
        }

        case PrintFormat.KEY_WIDTH: {
          width = PrintFormat.widthOption(key, value, subject);
          break;
        }

        case PrintFormat.KEY_MAX_DEPTH:
        case PrintFormat.KEY_MAX_ITEMS:
        case PrintFormat.KEY_MAX_LENGTH:
        case PrintFormat.KEY_MAX_TEXT:
        case PrintFormat.KEY_MAX_LINES: {
          limits.set(key, PrintFormat.#limitOption(key, value, subject));
          break;
        }

        default: {
          throw PrintFormat.#unknownOptions(options, fixed, subject);
        }
      }
    }

    if ((name === PrintFormat.FVJ1) && (layout !== null)) {
      throw FlanRuntimeError.optionNotForFormat(
        PrintFormat.KEY_LAYOUT, name, subject);
    } else if ((prefixed !== null) && !PrintFormat.#takesPrefix(name)) {
      throw FlanRuntimeError.optionNotForFormat(
        PrintFormat.KEY_PREFIXED, name, subject);
    } else if ((indent !== null) && (name === PrintFormat.FVJ1)) {
      throw FlanRuntimeError.optionNotForFormat(
        PrintFormat.KEY_INDENT, name, subject);
    } else if ((indent !== null) && (layout === PrintFormat.COMPACT)) {
      throw FlanRuntimeError.optionWithOption(PrintFormat.KEY_INDENT,
        `${PrintFormat.KEY_LAYOUT}: @${PrintFormat.COMPACT}`, subject);
    }

    if ((limits.size !== 0) && (name !== PrintFormat.DEBUG)) {
      throw FlanRuntimeError.optionNotForFormat(
        [...limits.keys()][0], name, subject);
    } else if (limits.has(PrintFormat.KEY_MAX_LINES)
        && (layout === PrintFormat.COMPACT)) {
      throw FlanRuntimeError.optionWithOption(PrintFormat.KEY_MAX_LINES,
        `${PrintFormat.KEY_LAYOUT}: @${PrintFormat.COMPACT}`, subject);
    }

    const indented = (name !== PrintFormat.FVJ1)
      && (layout !== PrintFormat.COMPACT);
    const style    = (palette === undefined)
      ? null
      : new PrintStyle(palette);

    const unspecified = [
      ...((palette === undefined) ? [PrintStyle.KEY_PALETTE] : []),
      ...((width === undefined) ? [PrintFormat.KEY_WIDTH] : [])
    ];

    return new PrintFormat(name, indented, prefixed ?? false, style, width,
      incrementalWrites, unspecified, indent ?? PrintFormat.DEFAULT_INDENT,
      false, PrintFormat.#limitsFrom(limits, indented));
  }

  /**
   * Gets the name which an option gives as a symbol. This is how every
   * option of the kind is read, here and in an options record of another
   * subject which shares these keys (`fvi`'s `--tty` record).
   *
   * @param {string} key The option's key.
   * @param {*} value The option's value.
   * @param {string} subject What the options are of, for the error (see
   *   `FlanRuntimeError.optionClass()`).
   * @returns {string} The symbol's string.
   * @throws {FlanRuntimeError} Thrown if the value is not a symbol.
   */
  static symbolOption(key, value, subject) {
    if (value.typeName !== 'symbol') {
      throw FlanRuntimeError.optionClass(
        key, ['Symbol'], value.className, subject);
    }

    return value.string;
  }

  /**
   * Gets the width which the `width` option gives: an `int` exactly,
   * whatever its size, as a `number` where it is a safe integer
   * (`Number.isSafeInteger()`) and otherwise as a `bigint` (its range is
   * the renderer's to check, and an error about it quotes it as given), or
   * the symbol {@link PrintFormat.NO_WIDTH_NAME} as
   * {@link PrintFormat.UNLIMITED_WIDTH}.
   *
   * @param {string} key The option's key.
   * @param {*} value The option's value.
   * @param {string} subject What the options are of, for the error (see
   *   `FlanRuntimeError.optionClass()`).
   * @returns {number|bigint} The width.
   * @throws {FlanRuntimeError} Thrown if the value is neither.
   */
  static widthOption(key, value, subject) {
    switch (value.typeName) {
      case 'int': {
        // A width past the safe integers is far out of range, and stays a
        // `bigint`, so that it never reads as another integer, or as
        // `Infinity`, which means no limit.
        const width = /** @type {bigint} */ (value.value);

        return ((width >= PrintFormat.#MIN_SAFE)
            && (width <= PrintFormat.#MAX_SAFE))
          ? Number(width)
          : width;
      }

      case 'symbol': {
        if (value.string !== PrintFormat.NO_WIDTH_NAME) {
          throw FlanRuntimeError.unknownPrintWidth(
            value.string, subject);
        }

        return PrintFormat.UNLIMITED_WIDTH;
      }

      default: {
        throw FlanRuntimeError.optionClass(
          key, ['Int', 'Symbol'], value.className, subject);
      }
    }
  }

  /**
   * Gets the limits past which the `debug` format cuts its text short, in a
   * layout, where the options give none.
   *
   * @param {boolean} indented Whether the layout is the indented one.
   * @returns {CutLimits} The limits.
   */
  static #defaultLimitsOf(indented) {
    return DebugStringifier.defaultLimitsOf(
      indented ? DebugStringifier.INDENTED : DebugStringifier.COMPACT);
  }

  /**
   * Gets the number which the `indent` option gives: an `int` from
   * {@link PrintFormat.MIN_INDENT} through {@link PrintFormat.MAX_INDENT}.
   *
   * @param {string} key The option's key.
   * @param {*} value The option's value.
   * @param {string} subject What the options are of, for the error (see
   *   `FlanRuntimeError.optionClass()`).
   * @returns {number} The number.
   * @throws {FlanRuntimeError} Thrown if the value is not such an `int`.
   */
  static #indentOption(key, value, subject) {
    if (value.typeName !== 'int') {
      throw FlanRuntimeError.optionClass(
        key, ['Int'], value.className, subject);
    }

    const indent = value.value;

    if ((indent < PrintFormat.MIN_INDENT)
        || (indent > PrintFormat.MAX_INDENT)) {
      throw FlanRuntimeError.optionWrongValue(key,
        `an integer from ${PrintFormat.MIN_INDENT} through`
        + ` ${PrintFormat.MAX_INDENT}`,
        String(indent), subject);
    }

    return Number(indent);
  }

  /**
   * Gets the number which the option of a limit gives: a positive `int`, or
   * `Infinity` for the symbol {@link PrintFormat.NO_LIMIT_NAME}. An `int` which
   * is not a safe integer is past the size of anything, so it becomes
   * `Infinity` too.
   *
   * @param {string} key The option's key.
   * @param {*} value The option's value.
   * @param {string} subject What the options are of, for the error (see
   *   `FlanRuntimeError.optionClass()`).
   * @returns {number} The number.
   * @throws {FlanRuntimeError} Thrown if the value is neither.
   */
  static #limitOption(key, value, subject) {
    switch (value.typeName) {
      case 'int': {
        if (value.value >= 1n) {
          return (value.value <= PrintFormat.#MAX_SAFE)
            ? Number(value.value)
            : Infinity;
        }

        throw PrintFormat.#wrongLimit(key, String(value.value), subject);
      }

      case 'symbol': {
        if (value.string === PrintFormat.NO_LIMIT_NAME) {
          return Infinity;
        }

        throw PrintFormat.#wrongLimit(
          key, `\`@${IdentifierUtil.nameTextOf(value.string)}\``, subject);
      }

      default: {
        throw FlanRuntimeError.optionClass(
          key, ['Int', 'Symbol'], value.className, subject);
      }
    }
  }

  /**
   * Makes the limits past which the text is cut short from the options which
   * give them, with the layout's default for each which is not given. The two
   * on the whole text are alternatives: where either is given, the other has no
   * limit unless it is given too.
   *
   * @param {ReadonlyMap<string, number>} given The limits given, by their keys.
   * @param {boolean} indented Whether the layout is the indented one.
   * @returns {CutLimits} The limits.
   */
  static #limitsFrom(given, indented) {
    const defaults = PrintFormat.#defaultLimitsOf(indented);

    if (given.size === 0) {
      return defaults;
    }

    const whole = (given.has(PrintFormat.KEY_MAX_TEXT)
        || given.has(PrintFormat.KEY_MAX_LINES))
      ? CutLimits.NONE
      : defaults;

    return new CutLimits(
      given.get(PrintFormat.KEY_MAX_DEPTH) ?? defaults.maxDepth,
      given.get(PrintFormat.KEY_MAX_ITEMS) ?? defaults.maxItems,
      given.get(PrintFormat.KEY_MAX_LENGTH) ?? defaults.maxLength,
      given.get(PrintFormat.KEY_MAX_TEXT) ?? whole.maxText,
      given.get(PrintFormat.KEY_MAX_LINES) ?? whole.maxLines);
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

  /**
   * Makes the error for options which have a key that is not an option (see
   * {@link PrintFormat.fromOptions}), naming every such key.
   *
   * @param {BaseFabricValue} options The options, a `record` value.
   * @param {boolean} fixed Whether the format is given apart from the
   *   options, so that `format` is not an option.
   * @param {string} subject What the options are of, for the error (see
   *   `FlanRuntimeError.optionClass()`).
   * @returns {FlanRuntimeError} The error.
   */
  static #unknownOptions(options, fixed, subject) {
    const known = [
      PrintFormat.KEY_LAYOUT, PrintFormat.KEY_PREFIXED, PrintFormat.KEY_INDENT,
      PrintFormat.KEY_INCREMENTAL_WRITES, PrintStyle.KEY_PALETTE,
      PrintFormat.KEY_WIDTH, ...PrintFormat.LIMIT_KEYS,
      ...(fixed ? [] : [PrintFormat.KEY_FORMAT])
    ];

    return FlanRuntimeError.unknownOption(
      BaseFabricValue.keysNotTaken(/** @type {*} */ (options).keys(),
        (k) => known.includes(k)),
      subject);
  }

  /**
   * Makes the error for an option of a limit whose value is of a class it
   * takes, and is not a limit.
   *
   * @param {string} key The option's key.
   * @param {string} actual What it is, as it reads after "got".
   * @param {string} subject What the options are of, for the error (see
   *   `FlanRuntimeError.optionClass()`).
   * @returns {FlanRuntimeError} The error.
   */
  static #wrongLimit(key, actual, subject) {
    return FlanRuntimeError.optionWrongValue(key,
      `a positive integer or \`@${PrintFormat.NO_LIMIT_NAME}\``, actual,
      subject);
  }

  static {
    Object.freeze(this);
  }
}
