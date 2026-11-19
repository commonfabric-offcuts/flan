import { FabrivalArgumentError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';

/**
 * How a printed value is styled, per the manual's page on streams: the color
 * depth and the palette. This is what the `color` and `palette` options of
 * a stream's `printValue()` come to, as given: a program asks for styling
 * and gives the whole palette to style by, and nothing here is detected
 * from where the output goes or supplied as a default. An instance holds
 * the two with their types checked, and no more: whether the depth is one
 * there is and whether the palette record is well-formed are for what
 * renders by it to say (`ValueFormatter`, in `@this/fabrival`), since the
 * renderer and its palettes are above this package. (The output width is
 * the `PrintFormat`'s, since it lays out plain text too.)
 */
export class PrintStyle {
  /** @type {string} The color depth's name. */
  #depth;

  /** @type {BaseFabricValue} The palette, a `record` value. */
  #palette;

  /**
   * Constructs an instance.
   *
   * @param {string} depth The color depth's name.
   * @param {BaseFabricValue} palette The palette, a `record` value.
   */
  constructor(depth, palette) {
    if (typeof depth !== 'string') {
      throw FabrivalArgumentError.mustBe('depth', 'string');
    } else if (!((palette instanceof BaseFabricValue)
        && (palette.typeName === 'record'))) {
      throw FabrivalArgumentError.mustBe('palette', 'record value');
    }

    this.#depth   = depth;
    this.#palette = palette;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The color depth's name. */
  get depth() {
    return this.#depth;
  }

  /** @returns {BaseFabricValue} The palette, a `record` value. */
  get palette() {
    return this.#palette;
  }

  //
  // Static members
  //

  /**
   * @type {string} Options key: the color depth, a symbol, or the symbol
   * {@link PrintStyle.NO_COLOR_NAME} for no color.
   */
  static KEY_COLOR = 'color';

  /**
   * @type {string} The symbol which, as the `color` option, means no color:
   * plain text, said outright.
   */
  static NO_COLOR_NAME = 'none';

  /**
   * @type {string} Options key: the palette, a record. It is the whole
   * palette, used as given.
   */
  static KEY_PALETTE = 'palette';

  static {
    Object.freeze(this);
  }
}
