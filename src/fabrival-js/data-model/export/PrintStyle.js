import { FabrivalArgumentError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';

/**
 * How a printed value is styled, per the manual's page on streams: the color
 * depth, the color mode, the palette overrides, and the output width. This
 * is what the style options of a stream's `printValue()` come to, as given:
 * a program asks for styling, and nothing here is detected from where the
 * output goes. An instance holds the options with their types checked and
 * their defaults in place, and no more: whether the depth and the mode are
 * ones there are, whether the palette record is well-formed, and whether the
 * width is one a renderer takes are for what renders by it to say
 * (`ValueFormatter`, in `@this/fabrival`), since the renderer and the
 * palettes are above this package.
 */
export class PrintStyle {
  /** @type {string} The color depth's name. */
  #depth;

  /** @type {string} The color mode's name. */
  #mode;

  /**
   * @type {?BaseFabricValue} The palette overrides, a `record` value, or
   * `null` for none.
   */
  #palette;

  /**
   * @type {number} The output width: a number of columns, or
   * {@link PrintStyle.UNLIMITED_WIDTH}.
   */
  #width;

  /**
   * Constructs an instance.
   *
   * @param {string} depth The color depth's name.
   * @param {string} [mode] The color mode's name.
   * @param {?BaseFabricValue} [palette] The palette overrides, a `record`
   *   value, or `null` for none.
   * @param {number} [width] The output width: an integer, or
   *   {@link PrintStyle.UNLIMITED_WIDTH}.
   */
  constructor(depth, mode = PrintStyle.DEFAULT_MODE, palette = null,
      width = PrintStyle.UNLIMITED_WIDTH) {
    if (typeof depth !== 'string') {
      throw FabrivalArgumentError.mustBe('depth', 'string');
    } else if (typeof mode !== 'string') {
      throw FabrivalArgumentError.mustBe('mode', 'string');
    } else if ((palette !== null)
        && !((palette instanceof BaseFabricValue)
          && (palette.typeName === 'record'))) {
      throw FabrivalArgumentError.mustBeOneOf(
        'palette', ['record value', 'null']);
    } else if ((width !== PrintStyle.UNLIMITED_WIDTH)
        && !Number.isInteger(width)) {
      throw FabrivalArgumentError.mustBeOneOf('width', ['integer', 'Infinity']);
    }

    this.#depth   = depth;
    this.#mode    = mode;
    this.#palette = palette;
    this.#width   = width;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The color depth's name. */
  get depth() {
    return this.#depth;
  }

  /** @returns {string} The color mode's name. */
  get mode() {
    return this.#mode;
  }

  /**
   * @returns {?BaseFabricValue} The palette overrides, a `record` value, or
   * `null` for none.
   */
  get palette() {
    return this.#palette;
  }

  /**
   * @returns {number} The output width: a number of columns, or
   * {@link PrintStyle.UNLIMITED_WIDTH}.
   */
  get width() {
    return this.#width;
  }

  //
  // Static members
  //

  /**
   * @type {string} The color mode when the options give none: `light`, which
   * is also what `fvi` takes a terminal to be when it cannot tell.
   */
  static DEFAULT_MODE = 'light';

  /**
   * @type {number} The output width which is no limit, and the width when
   * the options give none: `Infinity`, which is the renderer's value for it
   * (`AnsiRenderer.UNLIMITED_WIDTH`).
   */
  static UNLIMITED_WIDTH = Infinity;

  /**
   * @type {string} The symbol which, as the `width` option, means no limit:
   * the `none` of `fvi`'s `--tty-width=none`.
   */
  static NO_WIDTH_NAME = 'none';

  /**
   * @type {string} Options key: the color depth, a symbol, or `null` for no
   * color. The names here are those of `fvi`'s `--tty-` options without the
   * `tty`, in camel case.
   */
  static KEY_COLOR = 'color';

  /** @type {string} Options key: the color mode, a symbol. */
  static KEY_COLOR_MODE = 'colorMode';

  /** @type {string} Options key: the palette overrides, a record. */
  static KEY_COLOR_PALETTE = 'colorPalette';

  /**
   * @type {string} Options key: the output width, an `int` or the symbol
   * {@link PrintStyle.NO_WIDTH_NAME}.
   */
  static KEY_WIDTH = 'width';

  static {
    Object.freeze(this);
  }
}
