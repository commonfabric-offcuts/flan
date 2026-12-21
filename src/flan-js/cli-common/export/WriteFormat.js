import { FlanArgError } from '@this/error';
import { MessageText } from '@this/text-syntax';

import { FormatSpec } from '#x/FormatSpec';

/**
 * The `--write-format` option, parsed: `<format>[:<variants>]`, where
 * `<variants>` is a comma-separated list. The formats are `fval1` (the
 * default), `fvj1`, `json`, `jsonc`, and `debug`; the variants are
 * `indented` (the default for every format but `fvj1`), `compact`,
 * `prefixed`, and `indent=<n>`, the number of spaces per level of the
 * indented layout ({@link WriteFormat.MIN_INDENT} through
 * {@link WriteFormat.MAX_INDENT}; {@link WriteFormat.DEFAULT_INDENT} when not
 * given). A variant list with no format means `fval1:` and that list. `fvj1`
 * takes no variants, neither `json` nor `debug` takes `prefixed` (`jsonc`
 * does: each value then has the JSONC prefix on a line before it), and
 * `indent` does not combine with `compact`, which has no indentation.
 */
export class WriteFormat {
  /** @type {string} The format, one of {@link WriteFormat.FORMATS}. */
  #format;

  /**
   * @type {boolean} Whether to write the indented form (else the compact
   * one). Always `false` for `fvj1`, which has one form.
   */
  #indented;

  /**
   * @type {boolean} Whether to write the prefix: `fval1:` before each value,
   * or the JSONC prefix on a line before each value of `jsonc` output.
   */
  #prefixed;

  /**
   * @type {?number} The number of spaces per level of the indented layout,
   * if the option gives it, else `null`.
   */
  #indent;

  /**
   * Constructs an instance.
   *
   * @param {string} format The format, one of {@link WriteFormat.FORMATS}.
   * @param {boolean} indented Whether to write the indented form.
   * @param {boolean} prefixed Whether to write the prefix.
   * @param {?number} [indent] The number of spaces per level of the
   *   indented layout, or `null` if not given. It may be given only with the
   *   indented form.
   */
  constructor(format, indented, prefixed, indent = null) {
    if (!WriteFormat.FORMATS.includes(format)) {
      throw FlanArgError.mustBeOneOf('format', WriteFormat.FORMATS);
    } else if (typeof indented !== 'boolean') {
      throw FlanArgError.mustBe('indented', 'boolean');
    } else if (typeof prefixed !== 'boolean') {
      throw FlanArgError.mustBe('prefixed', 'boolean');
    } else if ((format === WriteFormat.FVJ1) && (indented || prefixed)) {
      throw FlanArgError.mustBe(
        'indented and prefixed', 'false, for format `fvj1`');
    } else if ((format === WriteFormat.JSON) && prefixed) {
      throw FlanArgError.mustBe(
        'prefixed', 'false, for format `json`');
    } else if ((format === WriteFormat.DEBUG) && prefixed) {
      throw FlanArgError.mustBe(
        'prefixed', 'false, for format `debug`');
    } else if ((indent !== null)
        && !(Number.isSafeInteger(indent)
          && (indent >= WriteFormat.MIN_INDENT)
          && (indent <= WriteFormat.MAX_INDENT))) {
      throw FlanArgError.mustBe('indent', 'integer in range, or null');
    } else if ((indent !== null) && !indented) {
      throw FlanArgError.mustBe('indent', 'null, for the compact form');
    }

    this.#format   = format;
    this.#indented = indented;
    this.#prefixed = prefixed;
    this.#indent   = indent;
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
   * @returns {?number} The number of spaces per level of the indented
   * layout, if the option gives it, else `null`.
   */
  get indent() {
    return this.#indent;
  }

  /** @returns {boolean} Whether to write the indented form. */
  get indented() {
    return this.#indented;
  }

  /** @returns {boolean} Whether to write the prefix. */
  get prefixed() {
    return this.#prefixed;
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

  /**
   * @type {ReadonlyArray<string>} The formats; the first is the default.
   */
  static FORMATS = Object.freeze([
    WriteFormat.FVAL1, WriteFormat.FVJ1, WriteFormat.JSON, WriteFormat.JSONC,
    WriteFormat.DEBUG
  ]);

  /** @type {string} Variant: the indented form. */
  static INDENTED = 'indented';

  /** @type {string} Variant: the compact form. */
  static COMPACT = 'compact';

  /** @type {string} Variant: with the prefix. */
  static PREFIXED = 'prefixed';

  /** @type {ReadonlyArray<string>} The variants written alone. */
  static VARIANTS = Object.freeze([
    WriteFormat.INDENTED, WriteFormat.COMPACT, WriteFormat.PREFIXED
  ]);

  /**
   * @type {string} Variant, with a value: the number of spaces per level of
   * the indented layout, `indent=<n>`.
   */
  static INDENT = 'indent';

  /** @type {ReadonlyArray<string>} The variants which take a value. */
  static VALUED_VARIANTS = Object.freeze([WriteFormat.INDENT]);

  /**
   * @type {number} The number of spaces per level of the indented layout
   * when the option does not give it.
   */
  static DEFAULT_INDENT = 2;

  /** @type {number} The least `indent` the option takes. */
  static MIN_INDENT = 1;

  /** @type {number} The most `indent` the option takes. */
  static MAX_INDENT = 16;

  /** @type {WriteFormat} The default: `fval1:indented`. */
  static DEFAULT = new WriteFormat(WriteFormat.FVAL1, true, false);

  /**
   * Parses an option value.
   *
   * @param {string} text The option value.
   * @returns {WriteFormat} The parsed format.
   * @throws {FlanArgError} Thrown if the value is malformed, with
   *   the message to report.
   */
  static parse(text) {
    const spec = FormatSpec.parse(text, {
      option:        '--write-format',
      kind:          'write',
      formats:       WriteFormat.FORMATS,
      variants:      WriteFormat.VARIANTS,
      valued:        WriteFormat.VALUED_VARIANTS,
      variantsAlone: true
    });

    const problem = (message) => FlanArgError.badFormatOption(message);
    const format  = spec.format;
    let   indented = (format !== WriteFormat.FVJ1);
    let   prefixed = false;
    let   indent   = null;

    if (spec.hasVariants) {
      if (spec.has(WriteFormat.INDENTED)
          && spec.has(WriteFormat.COMPACT)) {
        throw problem('`--write-format` cannot combine `indented` with `compact`.');
      } else if (spec.has(WriteFormat.INDENT)
          && spec.has(WriteFormat.COMPACT)) {
        throw problem('`--write-format` cannot combine `indent` with `compact`.');
      } else if (format === WriteFormat.FVJ1) {
        throw problem('`fvj1` takes no `--write-format` variants.');
      }

      if (spec.has(WriteFormat.COMPACT)) {
        indented = false;
      }

      if (spec.has(WriteFormat.PREFIXED)) {
        if (format === WriteFormat.JSON) {
          throw problem('`json` does not take the `prefixed` variant (`jsonc` does).');
        } else if (format === WriteFormat.DEBUG) {
          throw problem('`debug` does not take the `prefixed` variant.');
        }
        prefixed = true;
      }

      const indentText = spec.valueElseNull(WriteFormat.INDENT);

      if (indentText !== null) {
        indent = WriteFormat.#indentOf(indentText);
      }
    }

    return new WriteFormat(format, indented, prefixed, indent);
  }

  /**
   * Gets the number an `indent` variant's value gives: a whole number of
   * {@link WriteFormat.MIN_INDENT} through {@link WriteFormat.MAX_INDENT},
   * written in decimal digits only.
   *
   * @param {string} text The value as written.
   * @returns {number} The number.
   * @throws {FlanArgError} Thrown if the value is not such a number.
   */
  static #indentOf(text) {
    const number = /^[0-9]{1,3}$/.test(text) ? Number(text) : NaN;

    if (!((number >= WriteFormat.MIN_INDENT)
        && (number <= WriteFormat.MAX_INDENT))) {
      throw FlanArgError.badFormatOption(
        `\`--write-format\` variant \`indent\` must be an integer from ${WriteFormat.MIN_INDENT} through ${WriteFormat.MAX_INDENT}; got \`${MessageText.contentOf(text)}\`.`);
    }

    return number;
  }

  static {
    Object.freeze(this);
  }
}
