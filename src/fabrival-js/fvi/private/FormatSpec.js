import { FabrivalArgumentError } from '@this/fabrival';

/**
 * The shared grammar of the `--read-format` and `--write-format` option
 * values: `<format>[:<variants>]`, where `<variants>` is a comma-separated
 * list. This parses the shape and the vocabulary, reporting an unknown
 * format or variant, an empty or repeated variant, and (when the option
 * allows it) a variant list standing alone for the default format; what the
 * variants mean, and which combine, is each option's own business.
 */
export class FormatSpec {
  /** @type {string} The format. */
  #format;

  /**
   * @type {ReadonlyArray<string>} The variants, in the order written, each
   * once. Empty when none was written.
   */
  #variants;

  /**
   * Constructs an instance.
   *
   * @param {string} format The format.
   * @param {Array<string>} variants The variants.
   */
  constructor(format, variants) {
    this.#format   = format;
    this.#variants = Object.freeze([...variants]);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The format. */
  get format() {
    return this.#format;
  }

  /** @returns {boolean} Whether any variant was written. */
  get hasVariants() {
    return this.#variants.length !== 0;
  }

  /** @returns {ReadonlyArray<string>} The variants, in order, each once. */
  get variants() {
    return this.#variants;
  }

  /**
   * Tells whether a variant was written.
   *
   * @param {string} variant The variant.
   * @returns {boolean} `true` iff it was written.
   */
  has(variant) {
    return this.#variants.includes(variant);
  }

  //
  // Static members
  //

  /**
   * Parses an option value.
   *
   * @param {string} text The option value.
   * @param {object} config How to parse it.
   * @param {string} config.option The option's name, with its dashes, for
   *   messages.
   * @param {string} config.kind `read` or `write`, for messages.
   * @param {ReadonlyArray<string>} config.formats The format names; the
   *   first is the default.
   * @param {ReadonlyArray<string>} config.variants The variant names.
   * @param {boolean} config.variantsAlone Whether a variant list with no
   *   format means the default format and that list.
   * @returns {FormatSpec} The parsed value.
   * @throws {FabrivalArgumentError} Thrown if the value is malformed, with
   *   the message to report.
   */
  static parse(text, { option, kind, formats, variants, variantsAlone }) {
    if (typeof text !== 'string') {
      throw FabrivalArgumentError.mustBe('text', 'string');
    }

    const problem = (message) => FabrivalArgumentError.badFormatOption(message);
    const unknownFormat = (name) => problem(`Unknown ${kind} format: \`${name}\`.`);
    const colonAt = text.indexOf(':');
    let   format;
    let   variantText;

    if (text === '') {
      throw unknownFormat(text);
    } else if (colonAt === -1) {
      const commaAt = text.indexOf(',');

      if ((commaAt !== -1) && formats.includes(text.slice(0, commaAt))) {
        // A format name and then a comma: the likeliest intent is a format
        // and its variants, which take a colon between them.
        const fixed = `${text.slice(0, commaAt)}:${text.slice(commaAt + 1)}`;
        throw problem(
          `\`${option}\` takes a colon between a format and its variants: write \`${fixed}\`.`);
      } else if (formats.includes(text)) {
        format      = text;
        variantText = null;
      } else if (variantsAlone) {
        format      = formats[0];
        variantText = text;
      } else if (variants.includes(text)) {
        throw problem(`\`${text}\` is a variant, not a format: write \`${formats[0]}:${text}\`.`);
      } else {
        throw unknownFormat(text);
      }
    } else {
      format      = text.slice(0, colonAt);
      variantText = text.slice(colonAt + 1);

      if (!formats.includes(format)) {
        throw unknownFormat(format);
      }
    }

    const seen = [];

    if (variantText !== null) {
      for (const variant of variantText.split(',')) {
        if (variant === '') {
          throw problem(`\`${option}\` has an empty variant: \`${text}\`.`);
        } else if (!variants.includes(variant)) {
          throw (colonAt === -1)
            ? unknownFormat(variant)
            : problem(`Unknown ${kind}-format variant: \`${variant}\`.`);
        } else if (seen.includes(variant)) {
          throw problem(`\`${option}\` repeats \`${variant}\`.`);
        }
        seen.push(variant);
      }
    }

    return new FormatSpec(format, seen);
  }

  static {
    Object.freeze(this);
  }
}
