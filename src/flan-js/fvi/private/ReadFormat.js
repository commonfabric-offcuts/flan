import { FormatSpec } from '@this/cli-common';
import { FlanArgError } from '@this/error';
import { FabricDataFormats } from '@this/std-builtins';

/** @typedef {import('@this/std-builtins').FabricDataFormat} FabricDataFormat */

/**
 * The `--read-format` option, parsed: `<format>[:<variants>]`, where
 * `<variants>` is a comma-separated list. The formats are `fval1` (the
 * default), `fvj1`, `json`, `jsonc`, `string`, and `flan-code` (each the
 * data format of the same name, `flan-code` being `flanCode`). The variants
 * `multi` (the default) and `whole-file` are mutually exclusive: `multi`
 * reads a series of values (or strings), and `whole-file` reads the whole
 * input as exactly one. `flan-code` reads a whole program, so it is always
 * `whole-file`, and takes no `multi`.
 * For `string` with `multi`, one of `newline-separated` (the default),
 * `newline-terminated`, `null-separated`, and `null-terminated` specifies how
 * the input is split into strings; those take no other format and do not go
 * with `whole-file`. A variant list never stands alone: a format is always
 * named.
 */
export class ReadFormat {
  /** @type {string} The format, one of {@link ReadFormat.FORMATS}. */
  #format;

  /**
   * @type {boolean} Whether to read a series (the `multi` variant), else
   * exactly one (the `whole-file` variant).
   */
  #multi;

  /**
   * @type {?string} How to split `string` input, one of
   * {@link ReadFormat.SPLIT_VARIANTS}; `null` for every other case.
   */
  #separator;

  /** @type {boolean} Whether any variant was written. */
  #hasVariants;

  /**
   * Constructs an instance.
   *
   * @param {string} format The format, one of {@link ReadFormat.FORMATS}.
   * @param {boolean} multi Whether to read a series.
   * @param {?string} separator How to split `string` input, or `null`.
   * @param {boolean} [hasVariants] Whether any variant was written.
   */
  constructor(format, multi, separator, hasVariants = false) {
    if (!ReadFormat.FORMATS.includes(format)) {
      throw FlanArgError.mustBeOneOf('format', ReadFormat.FORMATS);
    } else if (typeof multi !== 'boolean') {
      throw FlanArgError.mustBe('multi', 'boolean');
    } else if (typeof hasVariants !== 'boolean') {
      throw FlanArgError.mustBe('hasVariants', 'boolean');
    }

    if ((format === ReadFormat.STRING) && multi) {
      if ((separator === null)
          || !ReadFormat.SPLIT_VARIANTS.includes(separator)) {
        throw FlanArgError.mustBeOneOf(
          'separator', ReadFormat.SPLIT_VARIANTS);
      }
    } else if (separator !== null) {
      throw FlanArgError.mustBe(
        'separator', 'null, except for `string` with `multi`');
    }

    this.#format      = format;
    this.#multi       = multi;
    this.#separator   = separator;
    this.#hasVariants = hasVariants;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {string} The name of the data format (`core.dataFormats`) of
   * the format, which `fvi` reads its input with: the format's own name,
   * with a hyphenated word in camel case (`flan-code` is `flanCode`).
   */
  get dataFormatName() {
    return ReadFormat.dataFormatNameOf(this.#format);
  }

  /** @returns {string} The format. */
  get format() {
    return this.#format;
  }

  /** @returns {boolean} Whether any variant was written. */
  get hasVariants() {
    return this.#hasVariants;
  }

  /** @returns {boolean} Whether the format is `string`. */
  get isString() {
    return this.#format === ReadFormat.STRING;
  }

  /** @returns {boolean} Whether to read a series. */
  get multi() {
    return this.#multi;
  }

  /**
   * @returns {?string} How to split `string` input, one of
   * {@link ReadFormat.SPLIT_VARIANTS}, or `null` for every other case.
   */
  get separator() {
    return this.#separator;
  }

  /**
   * @returns {boolean} Whether to read exactly one value from the whole
   * input.
   */
  get wholeFile() {
    return !this.#multi;
  }

  //
  // Static members
  //

  /** @type {string} Format: Flan code, a whole program, as its AST. */
  static FLAN_CODE = 'flan-code';

  /** @type {string} Format: the value syntax, FVAL. */
  static FVAL1 = 'fval1';

  /** @type {string} Format: the FVJ1 encoding. */
  static FVJ1 = 'fvj1';

  /** @type {string} Format: JSON. */
  static JSON = 'json';

  /** @type {string} Format: JSON with comments. */
  static JSONC = 'jsonc';

  /** @type {string} Format: the input as text, each item a string value. */
  static STRING = 'string';

  /**
   * @type {ReadonlyArray<string>} The formats; the first is the default.
   */
  static FORMATS = Object.freeze([
    ReadFormat.FVAL1, ReadFormat.FVJ1, ReadFormat.JSON, ReadFormat.JSONC,
    ReadFormat.STRING, ReadFormat.FLAN_CODE
  ]);

  /** @type {string} Variant: a series of values. */
  static MULTI = 'multi';

  /** @type {string} Variant: the whole input as exactly one value. */
  static WHOLE_FILE = 'whole-file';

  /** @type {string} Variant: strings between newlines. */
  static NEWLINE_SEPARATED = 'newline-separated';

  /** @type {string} Variant: strings each ended by a newline. */
  static NEWLINE_TERMINATED = 'newline-terminated';

  /** @type {string} Variant: strings between null bytes. */
  static NULL_SEPARATED = 'null-separated';

  /** @type {string} Variant: strings each ended by a null byte. */
  static NULL_TERMINATED = 'null-terminated';

  /**
   * @type {ReadonlyArray<string>} The variants that say how `string` input
   * is split; the first is the default.
   */
  static SPLIT_VARIANTS = Object.freeze([
    ReadFormat.NEWLINE_SEPARATED, ReadFormat.NEWLINE_TERMINATED,
    ReadFormat.NULL_SEPARATED, ReadFormat.NULL_TERMINATED
  ]);

  /** @type {ReadonlyArray<string>} The variants. */
  static VARIANTS = Object.freeze([
    ReadFormat.MULTI, ReadFormat.WHOLE_FILE, ...ReadFormat.SPLIT_VARIANTS
  ]);

  /** @type {ReadFormat} The default: `fval1:multi`. */
  static DEFAULT = new ReadFormat(ReadFormat.FVAL1, true, null);

  /**
   * Gets the data format (`core.dataFormats`) of a format, which `fvi`
   * reads it with (and parses `--arg-format` arguments with).
   *
   * @param {string} format The format, one of {@link ReadFormat.FORMATS}.
   * @returns {FabricDataFormat} The data format.
   */
  static dataFormatFor(format) {
    return /** @type {FabricDataFormat} */ (FabricDataFormats.forNameElseNull(
      ReadFormat.dataFormatNameOf(format)));
  }

  /**
   * Gets the name of the data format (`core.dataFormats`) of a format: the
   * format's own name, with a hyphenated word in camel case (`flan-code` is
   * `flanCode`).
   *
   * @param {string} format The format, one of {@link ReadFormat.FORMATS}.
   * @returns {string} The data format's name.
   */
  static dataFormatNameOf(format) {
    return format.replace(/-(.)/g, (match_unused, c) => c.toUpperCase());
  }

  /**
   * Parses an option value.
   *
   * @param {string} text The option value.
   * @returns {ReadFormat} The parsed format.
   * @throws {FlanArgError} Thrown if the value is malformed, with
   *   the message to report.
   */
  static parse(text) {
    const spec = FormatSpec.parse(text, {
      option:        '--read-format',
      kind:          'read',
      formats:       ReadFormat.FORMATS,
      variants:      ReadFormat.VARIANTS,
      variantsAlone: false
    });

    const problem = (message) => FlanArgError.badFormatOption(message);
    const format  = spec.format;
    const splits  =
      spec.variants.filter((v) => ReadFormat.SPLIT_VARIANTS.includes(v));

    if (spec.has(ReadFormat.MULTI) && spec.has(ReadFormat.WHOLE_FILE)) {
      throw problem('`--read-format` cannot combine `multi` with `whole-file`.');
    } else if (splits.length > 1) {
      throw problem(`\`--read-format\` cannot combine \`${splits[0]}\` with \`${splits[1]}\`.`);
    } else if ((splits.length === 1) && (format !== ReadFormat.STRING)) {
      throw problem(`\`${format}\` does not take the \`${splits[0]}\` variant (\`string\` does).`);
    } else if ((splits.length === 1) && spec.has(ReadFormat.WHOLE_FILE)) {
      throw problem(`\`--read-format\` cannot combine \`whole-file\` with \`${splits[0]}\`.`);
    } else if ((format === ReadFormat.FLAN_CODE)
        && spec.has(ReadFormat.MULTI)) {
      throw problem('`flan-code` does not take the `multi` variant (it reads a whole program).');
    }

    const multi     = !spec.has(ReadFormat.WHOLE_FILE)
      && (format !== ReadFormat.FLAN_CODE);
    const separator = ((format === ReadFormat.STRING) && multi)
      ? (splits[0] ?? ReadFormat.NEWLINE_SEPARATED)
      : null;

    return new ReadFormat(format, multi, separator, spec.hasVariants);
  }

  static {
    Object.freeze(this);
  }
}
