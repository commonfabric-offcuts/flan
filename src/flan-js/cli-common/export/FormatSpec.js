import { FlanArgError } from '@this/error';
import { MessageText } from '@this/text-syntax';

/**
 * The shared grammar of the `--read-format` and `--write-format` option
 * values: `<format>[:<variants>]`, where `<variants>` is a comma-separated
 * list. A variant is a name alone, or, for a variant which takes a value, a
 * name and its value, `<name>=<value>`. This parses the shape and the
 * vocabulary, reporting an unknown format or variant, an empty or repeated
 * variant, a value given to a variant which takes none, a variant which
 * takes one written without it, and (when the option allows it) a variant
 * list standing alone for the default format; what the variants mean, which
 * combine, and which values they take is each option's own business.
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
   * @type {ReadonlyMap<string, string>} The values of the variants which
   * take one, by name, each as written after its `=`.
   */
  #values;

  /**
   * Constructs an instance.
   *
   * @param {string} format The format.
   * @param {Array<string>} variants The variants, by name.
   * @param {Map<string, string>} [values] The values of the variants which
   *   take one, by name.
   */
  constructor(format, variants, values = new Map()) {
    this.#format   = format;
    this.#variants = Object.freeze([...variants]);
    this.#values   = new Map(values);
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

  /**
   * @returns {ReadonlyArray<string>} The variants, by name, in order, each
   * once.
   */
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

  /**
   * Gets the value written for a variant which takes one.
   *
   * @param {string} variant The variant's name.
   * @returns {?string} Its value as written, or `null` if it was not
   *   written.
   */
  valueElseNull(variant) {
    return this.#values.get(variant) ?? null;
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
   * @param {ReadonlyArray<string>} config.variants The names of the variants
   *   which are written alone.
   * @param {ReadonlyArray<string>} [config.valued] The names of the variants
   *   which take a value, `<name>=<value>`.
   * @param {boolean} config.variantsAlone Whether a variant list with no
   *   format means the default format and that list.
   * @returns {FormatSpec} The parsed value.
   * @throws {FlanArgError} Thrown if the value is malformed, with
   *   the message to report.
   */
  static parse(text, {
    option, kind, formats, variants, valued = [], variantsAlone
  }) {
    if (typeof text !== 'string') {
      throw FlanArgError.mustBe('text', 'string');
    }

    const problem = (message) => FlanArgError.badFormatOption(message);
    const unknownFormat = (name) =>
      problem(`Unknown ${kind} format: \`${MessageText.contentOf(name)}\`.`);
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
          `\`${option}\` takes a colon between a format and its variants: write \`${MessageText.contentOf(fixed)}\`.`);
      } else if (formats.includes(text)) {
        format      = text;
        variantText = null;
      } else if (variantsAlone) {
        format      = formats[0];
        variantText = text;
      } else if (variants.includes(text)
          || valued.includes(FormatSpec.#nameOf(text))) {
        throw problem(`\`${MessageText.contentOf(text)}\` is a variant, not a format: write \`${formats[0]}:${MessageText.contentOf(text)}\`.`);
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

    const seen   = [];
    const values = new Map();

    if (variantText !== null) {
      for (const variant of variantText.split(',')) {
        const name     = FormatSpec.#nameOf(variant);
        const hasValue = (name !== variant);

        if (variant === '') {
          throw problem(`\`${option}\` has an empty variant: \`${MessageText.contentOf(text)}\`.`);
        } else if (variants.includes(name)) {
          if (hasValue) {
            throw problem(`\`${option}\` variant \`${name}\` takes no value: \`${MessageText.contentOf(variant)}\`.`);
          }
        } else if (valued.includes(name)) {
          if (!hasValue) {
            throw problem(`\`${option}\` variant \`${name}\` takes a value: write \`${name}=<value>\`.`);
          }
        } else {
          throw (colonAt === -1)
            ? unknownFormat(variant)
            : problem(`Unknown ${kind}-format variant: \`${MessageText.contentOf(name)}\`.`);
        }

        if (seen.includes(name)) {
          throw problem(`\`${option}\` repeats \`${name}\`.`);
        }

        seen.push(name);

        if (hasValue) {
          values.set(name, variant.slice(name.length + 1));
        }
      }
    }

    return new FormatSpec(format, seen, values);
  }

  /**
   * Gets the name of a variant as written: the text before its `=`, if it
   * has one, else the whole of it.
   *
   * @param {string} variant The variant as written.
   * @returns {string} Its name.
   */
  static #nameOf(variant) {
    const equalsAt = variant.indexOf('=');

    return (equalsAt === -1) ? variant : variant.slice(0, equalsAt);
  }

  static {
    Object.freeze(this);
  }
}
