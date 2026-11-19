import { FabrivalArgumentError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';

/**
 * How a printed value is styled, per the manual's page on streams: the
 * palette. This is what the `palette` option of a stream's `printValue()`
 * comes to, as given: a program gives the whole palette to style by, each of
 * its colors exactly the color to write, and nothing here is detected from
 * where the output goes or supplied as a default. An instance holds the
 * palette with its type checked, and no more: whether the palette record is
 * well-formed is for what renders by it to say (`ValueFormatter`, in
 * `@this/fabrival`), since the renderer and its palettes are above this
 * package. (The output width is the `PrintFormat`'s, since it lays out plain
 * text too.)
 */
export class PrintStyle {
  /** @type {BaseFabricValue} The palette, a `record` value. */
  #palette;

  /**
   * Constructs an instance.
   *
   * @param {BaseFabricValue} palette The palette, a `record` value.
   */
  constructor(palette) {
    if (!((palette instanceof BaseFabricValue)
        && (palette.typeName === 'record'))) {
      throw FabrivalArgumentError.mustBe('palette', 'record value');
    }

    this.#palette = palette;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {BaseFabricValue} The palette, a `record` value. */
  get palette() {
    return this.#palette;
  }

  //
  // Static members
  //

  /**
   * @type {string} Options key: the palette, a record. It is the whole
   * palette, used as given.
   */
  static KEY_PALETTE = 'palette';

  static {
    Object.freeze(this);
  }
}
