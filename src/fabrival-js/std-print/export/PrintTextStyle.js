import { BaseFabricValue } from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

/**
 * How printed text is styled, per the manual's page on streams: one style
 * for the whole of the text. This is what the options record of a stream's
 * `printStr()` comes to when it gives a style, as given: each of the style's
 * colors is exactly the color to write, and nothing here is detected from
 * where the output goes. An instance holds the style with its type checked,
 * and no more: whether the style record is well-formed is for what renders
 * by it to say (`ValueFormatter`, which reads it as a `@this/std-tty`
 * `Style`).
 */
export class PrintTextStyle {
  /** @type {BaseFabricValue} The style, a `record` value. */
  #style;

  /**
   * Constructs an instance.
   *
   * @param {BaseFabricValue} style The style, a `record` value: a style
   *   record, as a palette's entry is.
   */
  constructor(style) {
    if (!((style instanceof BaseFabricValue)
        && (style.typeName === 'record'))) {
      throw FabrivalArgumentError.mustBe('style', 'record value');
    }

    this.#style = style;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {BaseFabricValue} The style, a `record` value. */
  get style() {
    return this.#style;
  }

  //
  // Static members
  //

  /** @type {string} Options key: the style, a record. */
  static KEY_STYLE = 'style';

  /**
   * Makes an instance from the options record of a stream's `printStr()`,
   * as the manual's page on streams defines it, or `null` for plain text:
   * with a `style`, the text is styled by it, and with no key it is plain.
   *
   * @param {BaseFabricValue} options The options, a `record` value.
   * @param {string} [subject] What the options are of, for errors (see
   *   `FabrivalRuntimeError.printOptionType()`): `print` (the default), or
   *   `keyword` for `printStr()`'s keyword arguments.
   * @returns {?PrintTextStyle} The style, or `null` for plain text.
   * @throws {FabrivalRuntimeError} Thrown if the record has a key which is
   *   not an option, or an option of the wrong type.
   */
  static fromOptions(options, subject = 'print') {
    BaseFabricValue.mustBeValue(options);

    if (options.typeName !== 'record') {
      throw FabrivalArgumentError.mustBe('options', 'record value');
    }

    /** @type {?BaseFabricValue} */
    let style = null;

    const entries = /** @type {Iterable<[string, *]>} */ (
      /** @type {*} */ (options).entries());

    for (const [key, value] of entries) {
      switch (key) {
        case PrintTextStyle.KEY_STYLE: {
          if (value.typeName !== 'record') {
            throw FabrivalRuntimeError.printOptionType(
              key, ['record'], value.typeName, subject);
          }
          style = value;
          break;
        }

        default: {
          throw FabrivalRuntimeError.unknownPrintOption(key, subject);
        }
      }
    }

    return (style === null) ? null : new PrintTextStyle(style);
  }

  static {
    Object.freeze(this);
  }
}
