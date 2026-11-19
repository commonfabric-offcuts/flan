import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { PrintStyle } from '#x/PrintStyle';

/**
 * How printed text is styled, per the manual's page on streams: the color
 * depth and one style for the whole of the text. This is what the options
 * record of a stream's `printStr()` comes to when it asks for a style, as
 * given: nothing here is detected from where the output goes. An instance
 * holds the two with their types checked, and no more: whether the depth is
 * one there is and whether the style record is well-formed are for what
 * renders by it to say (`ValueFormatter`, in `@this/fabrival`), since styles
 * are above this package.
 */
export class PrintTextStyle {
  /** @type {string} The color depth's name. */
  #depth;

  /** @type {BaseFabricValue} The style, a `record` value. */
  #style;

  /**
   * Constructs an instance.
   *
   * @param {string} depth The color depth's name.
   * @param {BaseFabricValue} style The style, a `record` value: a style
   *   record, as a palette's entry is.
   */
  constructor(depth, style) {
    if (typeof depth !== 'string') {
      throw FabrivalArgumentError.mustBe('depth', 'string');
    } else if (!((style instanceof BaseFabricValue)
        && (style.typeName === 'record'))) {
      throw FabrivalArgumentError.mustBe('style', 'record value');
    }

    this.#depth = depth;
    this.#style = style;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The color depth's name. */
  get depth() {
    return this.#depth;
  }

  /** @returns {BaseFabricValue} The style, a `record` value. */
  get style() {
    return this.#style;
  }

  //
  // Static members
  //

  /**
   * @type {string} Options key: the color depth, a symbol, or the symbol
   * {@link PrintTextStyle.NO_COLOR_NAME} for no color. It is the `color` of
   * `printValue()`'s options.
   */
  static KEY_COLOR = PrintStyle.KEY_COLOR;

  /** @type {string} Options key: the style, a record. */
  static KEY_STYLE = 'style';

  /**
   * @type {string} The symbol which, as the `color` option, means no color:
   * plain text, said outright.
   */
  static NO_COLOR_NAME = PrintStyle.NO_COLOR_NAME;

  /**
   * Makes an instance from the options record of a stream's `printStr()`,
   * as the manual's page on streams defines it, or `null` for plain text.
   * `color` and `style` go together: a `color` which is a depth needs the
   * `style`, and a `style` with no `color` key at all is an error. With no
   * key, and with `color: @none` (with which a `style` is checked for its
   * type and not used), the text is plain.
   *
   * @param {BaseFabricValue} options The options, a `record` value.
   * @returns {?PrintTextStyle} The style, or `null` for plain text.
   * @throws {FabrivalRuntimeError} Thrown if the record has a key which is
   *   not an option, an option of the wrong type, a `style` with no `color`,
   *   or a depth with no `style`.
   */
  static fromOptions(options) {
    BaseFabricValue.mustBeValue(options);

    if (options.typeName !== 'record') {
      throw FabrivalArgumentError.mustBe('options', 'record value');
    }

    // As given: `undefined` for a key the record lacks, and a `null` depth
    // for `@none`.
    /** @type {string|null|undefined} */
    let depth;
    /** @type {BaseFabricValue|undefined} */
    let style;

    const entries = /** @type {Iterable<[string, *]>} */ (
      /** @type {*} */ (options).entries());

    for (const [key, value] of entries) {
      switch (key) {
        case PrintTextStyle.KEY_COLOR: {
          if (value.typeName !== 'symbol') {
            throw FabrivalRuntimeError.printOptionType(
              key, ['symbol'], value.typeName);
          }

          depth = (value.string === PrintTextStyle.NO_COLOR_NAME)
            ? null
            : value.string;
          break;
        }

        case PrintTextStyle.KEY_STYLE: {
          if (value.typeName !== 'record') {
            throw FabrivalRuntimeError.printOptionType(
              key, ['record'], value.typeName);
          }

          style = value;
          break;
        }

        default: {
          throw FabrivalRuntimeError.unknownPrintOption(key);
        }
      }
    }

    if (depth === undefined) {
      if (style !== undefined) {
        throw FabrivalRuntimeError.printOptionNeedsOption(
          PrintTextStyle.KEY_STYLE, PrintTextStyle.KEY_COLOR);
      }

      return null;
    } else if (depth === null) {
      return null;
    } else if (style === undefined) {
      throw FabrivalRuntimeError.printOptionNeedsOption(
        PrintTextStyle.KEY_COLOR, PrintTextStyle.KEY_STYLE);
    }

    return new PrintTextStyle(depth, style);
  }

  static {
    Object.freeze(this);
  }
}
