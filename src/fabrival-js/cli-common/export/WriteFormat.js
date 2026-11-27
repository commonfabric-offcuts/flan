import { FabrivalArgumentError } from '@this/fabrival';

import { FormatSpec } from '#x/FormatSpec';

/**
 * The `--write-format` option, parsed: `<format>[:<variants>]`, where
 * `<variants>` is a comma-separated list. The formats are `fval1` (the
 * default), `fvj1`, `json`, `jsonc`, and `debug`; the variants are
 * `simple-indented` (the default for every format but `fvj1`), `compact`,
 * and `prefixed`. A variant list with no format means `fval1:` and that
 * list. `fvj1` takes no variants, and neither `json` nor `debug` takes
 * `prefixed` (`jsonc` does: each value then has the JSONC prefix on a line
 * before it).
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
   * Constructs an instance.
   *
   * @param {string} format The format, one of {@link WriteFormat.FORMATS}.
   * @param {boolean} indented Whether to write the indented form.
   * @param {boolean} prefixed Whether to write the prefix.
   */
  constructor(format, indented, prefixed) {
    if (!WriteFormat.FORMATS.includes(format)) {
      throw FabrivalArgumentError.mustBeOneOf('format', WriteFormat.FORMATS);
    } else if (typeof indented !== 'boolean') {
      throw FabrivalArgumentError.mustBe('indented', 'boolean');
    } else if (typeof prefixed !== 'boolean') {
      throw FabrivalArgumentError.mustBe('prefixed', 'boolean');
    } else if ((format === WriteFormat.FVJ1) && (indented || prefixed)) {
      throw FabrivalArgumentError.mustBe(
        'indented and prefixed', 'false, for format `fvj1`');
    } else if ((format === WriteFormat.JSON) && prefixed) {
      throw FabrivalArgumentError.mustBe(
        'prefixed', 'false, for format `json`');
    } else if ((format === WriteFormat.DEBUG) && prefixed) {
      throw FabrivalArgumentError.mustBe(
        'prefixed', 'false, for format `debug`');
    }

    this.#format   = format;
    this.#indented = indented;
    this.#prefixed = prefixed;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The format. */
  get format() {
    return this.#format;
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

  /** @type {string} Format: the `debug` form, which never fails. */
  static DEBUG = 'debug';

  /**
   * @type {ReadonlyArray<string>} The formats; the first is the default.
   */
  static FORMATS = Object.freeze([
    WriteFormat.FVAL1, WriteFormat.FVJ1, WriteFormat.JSON, WriteFormat.JSONC,
    WriteFormat.DEBUG
  ]);

  /** @type {string} Variant: the indented form. */
  static SIMPLE_INDENTED = 'simple-indented';

  /** @type {string} Variant: the compact form. */
  static COMPACT = 'compact';

  /** @type {string} Variant: with the prefix. */
  static PREFIXED = 'prefixed';

  /** @type {ReadonlyArray<string>} The variants. */
  static VARIANTS = Object.freeze([
    WriteFormat.SIMPLE_INDENTED, WriteFormat.COMPACT, WriteFormat.PREFIXED
  ]);

  /** @type {WriteFormat} The default: `fval1:simple-indented`. */
  static DEFAULT = new WriteFormat(WriteFormat.FVAL1, true, false);

  /**
   * Parses an option value.
   *
   * @param {string} text The option value.
   * @returns {WriteFormat} The parsed format.
   * @throws {FabrivalArgumentError} Thrown if the value is malformed, with
   *   the message to report.
   */
  static parse(text) {
    const spec = FormatSpec.parse(text, {
      option:        '--write-format',
      kind:          'write',
      formats:       WriteFormat.FORMATS,
      variants:      WriteFormat.VARIANTS,
      variantsAlone: true
    });

    const problem = (message) => FabrivalArgumentError.badFormatOption(message);
    const format  = spec.format;
    let   indented = (format !== WriteFormat.FVJ1);
    let   prefixed = false;

    if (spec.hasVariants) {
      if (spec.has(WriteFormat.SIMPLE_INDENTED)
          && spec.has(WriteFormat.COMPACT)) {
        throw problem('`--write-format` cannot combine `simple-indented` with `compact`.');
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
    }

    return new WriteFormat(format, indented, prefixed);
  }

  static {
    Object.freeze(this);
  }
}
