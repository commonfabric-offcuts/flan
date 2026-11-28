import { FabrivalArgumentError } from '@this/fabrival';

/**
 * The color mode, `light` or `dark`: which of the two default palettes `fvi`
 * colors with, named for the terminal background each suits. The `colorMode`
 * of the `--tty` option gives one, or `auto`, which has the CLI ask the
 * terminal for its background color and judge it by its luma. This class is
 * the color part of that: the query, and the parsing and judging of its
 * reply. `TerminalReply` sorts the replies from the rest of what is read
 * back, and `@this/cli-node`'s `TerminalQuery` does the terminal I/O.
 */
export class ColorMode {
  //
  // Static members
  //

  /** @type {string} Mode: for a light background. */
  static LIGHT = 'light';

  /** @type {string} Mode: for a dark background. */
  static DARK = 'dark';

  /** @type {string} Option value: detect the terminal background. */
  static AUTO = 'auto';

  /** @type {ReadonlyArray<string>} The two modes. */
  static MODES = Object.freeze([ColorMode.LIGHT, ColorMode.DARK]);

  /** @type {ReadonlyArray<string>} The option values: the modes and `auto`. */
  static OPTION_VALUES = Object.freeze([
    ColorMode.LIGHT, ColorMode.DARK, ColorMode.AUTO
  ]);

  /**
   * @type {number} The luma (0 through 255) at or above which a background
   * is light.
   */
  static LIGHT_LUMA = 128;

  /** @type {string} The escape character. */
  static #ESC = '\x1b';

  /** @type {string} The bell character. */
  static #BEL = '\x07';

  /**
   * @type {string} The query which asks a terminal for its background
   * color, xterm's OSC 11 with `?` as the color, per xterm's `ctlseqs`
   * document.
   */
  static QUERY = `${ColorMode.#ESC}]11;?${ColorMode.#BEL}`;

  /**
   * @type {RegExp} Matches a complete reply to {@link ColorMode.QUERY}:
   * `ESC ] 11 ;` through the terminator, BEL or `ESC \`, capturing the
   * three components when the reply is well-formed (a reply which is
   * terminated but not of the `rgb:` form matches without captures).
   */
  static REPLY_REGEX = new RegExp(
    `${ColorMode.#ESC}\\]11;`
    + '(?:rgb:([0-9a-fA-F]{1,4})/([0-9a-fA-F]{1,4})/([0-9a-fA-F]{1,4})'
    + `|[^${ColorMode.#BEL}${ColorMode.#ESC}]*)`
    + `(?:${ColorMode.#BEL}|${ColorMode.#ESC}\\\\)`);

  /**
   * Parses a terminal's reply to {@link ColorMode.QUERY}: `ESC ] 11 ;
   * rgb:<R>/<G>/<B>`, each component one to four hex digits, terminated by
   * BEL or by `ESC \`. The reply may be preceded or followed by other bytes,
   * which are ignored.
   *
   * @param {string} text The bytes read, as a string (each byte one code
   *   unit).
   * @returns {?{ r: number, g: number, b: number }} The color, each
   *   component 0 through 255, or `null` if the text holds no well-formed
   *   reply.
   */
  static parseOscReply(text) {
    if (typeof text !== 'string') {
      throw FabrivalArgumentError.mustBe('text', 'string');
    }

    const match = ColorMode.REPLY_REGEX.exec(text);

    if (!match || (match[1] === undefined)) {
      return null;
    }

    const [, r, g, b] = match;

    return {
      r: ColorMode.#componentTo8Bit(r),
      g: ColorMode.#componentTo8Bit(g),
      b: ColorMode.#componentTo8Bit(b)
    };
  }

  /**
   * Judges the mode for a background color: `light` when its luma, `0.299 R
   * + 0.587 G + 0.114 B` (the ITU-R BT.601 coefficients) on components 0
   * through 255, is at least
   * {@link ColorMode.LIGHT_LUMA}, and `dark` otherwise.
   *
   * @param {{ r: number, g: number, b: number }} color The color.
   * @returns {string} The mode.
   */
  static modeOf(color) {
    const r = ColorMode.#checkComponent('r', color.r);
    const g = ColorMode.#checkComponent('g', color.g);
    const b = ColorMode.#checkComponent('b', color.b);
    // The luma scaled by 1000, in integers, so that the comparison is exact.
    const luma1000 = (299 * r) + (587 * g) + (114 * b);

    return (luma1000 >= (ColorMode.LIGHT_LUMA * 1000))
      ? ColorMode.LIGHT
      : ColorMode.DARK;
  }

  /**
   * Checks a color component.
   *
   * @param {string} name The component name, for the error.
   * @param {number} value The value.
   * @returns {number} `value`, if it is an integer 0 through 255.
   */
  static #checkComponent(name, value) {
    if (!Number.isInteger(value) || (value < 0) || (value > 255)) {
      throw FabrivalArgumentError.mustBe(`color.${name}`, 'integer 0..255');
    }

    return value;
  }

  /**
   * Scales a reply component of one to four hex digits to eight bits: the
   * top two digits of its four-digit form (`f` is `ff`, `1e` is `1e`,
   * `1e1e` is `1e`).
   *
   * @param {string} hex The component.
   * @returns {number} The value, 0 through 255.
   */
  static #componentTo8Bit(hex) {
    const padded = (hex.length === 1) ? `${hex}${hex}` : hex;

    return parseInt(padded.slice(0, 2), 16);
  }

  static {
    Object.freeze(this);
  }
}
