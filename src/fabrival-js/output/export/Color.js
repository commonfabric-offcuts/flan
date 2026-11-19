import {
  BaseFabricValue, FabricRecord, FabricString
} from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

/**
 * A color for styled output, known at all three depths a renderer may write:
 * one of the sixteen standard terminal colors by name, a 256-color index, and
 * an RGB value. A color may be given at any one depth or several; what is not
 * given is derived from the most precise depth that is, by the rules the
 * manual's `fvi/fvi-tty.md` states (the xterm tables upward, nearest-color
 * downward). The statics are the sixteen standard colors.
 */
export class Color {
  /** @type {string} The 16-color name. */
  #name;

  /** @type {number} The 256-color index. */
  #index;

  /** @type {string} The RGB value, six lowercase hex digits. */
  #rgb;

  /**
   * Constructs an instance.
   *
   * @param {object} parts The parts, at least one of: `name` (one of
   *   {@link Color.NAMES}), `index` (`0` through `255`), and `rgb` (six hex
   *   digits). A part not given is derived from the most precise one given:
   *   `rgb`, then `index`, then `name`.
   */
  constructor(parts) {
    const { name = null, index = null, rgb = null } = parts;

    if ((name !== null) && !Color.NAMES.includes(name)) {
      throw FabrivalArgumentError.unknownColorName(name);
    } else if ((index !== null)
        && (!Number.isInteger(index) || (index < 0) || (index > 255))) {
      throw FabrivalArgumentError.invalidColor('a 256-color index is an integer 0 through 255');
    } else if ((rgb !== null)
        && ((typeof rgb !== 'string') || !/^[0-9a-fA-F]{6}$/.test(rgb))) {
      throw FabrivalArgumentError.invalidColor('an RGB value is six hex digits');
    } else if ((name === null) && (index === null) && (rgb === null)) {
      throw FabrivalArgumentError.invalidColor('no depth given');
    }

    let finalRgb = rgb?.toLowerCase() ?? null;

    if (finalRgb === null) {
      finalRgb = (index !== null)
        ? Color.#rgbOfIndex(index)
        : Color.#rgbOfIndex(Color.NAMES.indexOf(name));
    }

    const finalIndex = index ?? (((rgb === null) && (name !== null))
      ? Color.NAMES.indexOf(name)
      : Color.#nearest(finalRgb, 16, 255));
    const finalName = name ?? Color.NAMES[Color.#nearest(finalRgb, 0, 15)];

    this.#name  = finalName;
    this.#index = finalIndex;
    this.#rgb   = finalRgb;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {number} The SGR background code at depth `ansi16`. */
  get backgroundCodeAnsi16() {
    return this.codeAnsi16 + 10;
  }

  /** @returns {number} The SGR foreground code at depth `ansi16`. */
  get codeAnsi16() {
    const i = Color.NAMES.indexOf(this.#name);

    return (i < 8) ? (30 + i) : (90 + i - 8);
  }

  /** @returns {number} The 256-color index. */
  get index() {
    return this.#index;
  }

  /** @returns {string} The 16-color name. */
  get name() {
    return this.#name;
  }

  /** @returns {string} The RGB value, six lowercase hex digits. */
  get rgb() {
    return this.#rgb;
  }

  /**
   * @returns {Array<number>} The RGB value as three components, `0` through
   * `255`.
   */
  get rgbComponents() {
    return Color.#componentsOf(this.#rgb);
  }

  /**
   * Converts this color to a value which {@link Color.fromValue} makes the
   * same color from: a record giving it at every depth, so that nothing is
   * derived on the way back.
   *
   * @returns {FabricRecord} The value.
   */
  toValue() {
    return new FabricRecord([
      ['ansi16', new FabricString(this.#name)],
      ['rgb', new FabricString(`#${this.#rgb}`)],
      ['xterm256', new FabricString(`xterm${this.#index}`)]
    ]);
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} The sixteen standard color names, in the
   * order of their codes: the eight normal ones, then the eight bright ones.
   */
  static NAMES = Object.freeze([
    'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
    'brightBlack', 'brightRed', 'brightGreen', 'brightYellow',
    'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'
  ]);

  /**
   * @type {ReadonlyArray<string>} The xterm RGB values of the sixteen
   * standard colors, in name order.
   */
  static #STANDARD_RGB = Object.freeze([
    '000000', 'cd0000', '00cd00', 'cdcd00', '0000ee', 'cd00cd', '00cdcd',
    'e5e5e5', '7f7f7f', 'ff0000', '00ff00', 'ffff00', '5c5cff', 'ff00ff',
    '00ffff', 'ffffff'
  ]);

  /**
   * @type {ReadonlyArray<number>} The component levels of the 6x6x6 color
   * cube, indices 16 through 231. The cube and the gray ramp (indices 232
   * through 255, values 8 to 238 by 10) are xterm's 256-color extension, as
   * its `256colres.pl` defines them.
   */
  static #CUBE_LEVELS = Object.freeze([0, 95, 135, 175, 215, 255]);

  /**
   * @type {Array<Array<number>>} The RGB components of all 256 indexed
   * colors, in index order.
   */
  static #INDEXED = Array.from({ length: 256 }, (v_unused, i) => {
    if (i < 16) {
      return Color.#componentsOf(Color.#STANDARD_RGB[i]);
    } else if (i < 232) {
      const n = i - 16;
      return [
        Color.#CUBE_LEVELS[Math.floor(n / 36)],
        Color.#CUBE_LEVELS[Math.floor(n / 6) % 6],
        Color.#CUBE_LEVELS[n % 6]
      ];
    } else {
      const gray = 8 + ((i - 232) * 10);
      return [gray, gray, gray];
    }
  });

  /** @type {Color} Standard black. */
  static BLACK = new Color({ name: 'black' });

  /** @type {Color} Standard red. */
  static RED = new Color({ name: 'red' });

  /** @type {Color} Standard green. */
  static GREEN = new Color({ name: 'green' });

  /** @type {Color} Standard yellow. */
  static YELLOW = new Color({ name: 'yellow' });

  /** @type {Color} Standard blue. */
  static BLUE = new Color({ name: 'blue' });

  /** @type {Color} Standard magenta. */
  static MAGENTA = new Color({ name: 'magenta' });

  /** @type {Color} Standard cyan. */
  static CYAN = new Color({ name: 'cyan' });

  /** @type {Color} Standard white. */
  static WHITE = new Color({ name: 'white' });

  /** @type {Color} Standard bright black (gray). */
  static BRIGHT_BLACK = new Color({ name: 'brightBlack' });

  /** @type {Color} Standard bright red. */
  static BRIGHT_RED = new Color({ name: 'brightRed' });

  /** @type {Color} Standard bright green. */
  static BRIGHT_GREEN = new Color({ name: 'brightGreen' });

  /** @type {Color} Standard bright yellow. */
  static BRIGHT_YELLOW = new Color({ name: 'brightYellow' });

  /** @type {Color} Standard bright blue. */
  static BRIGHT_BLUE = new Color({ name: 'brightBlue' });

  /** @type {Color} Standard bright magenta. */
  static BRIGHT_MAGENTA = new Color({ name: 'brightMagenta' });

  /** @type {Color} Standard bright cyan. */
  static BRIGHT_CYAN = new Color({ name: 'brightCyan' });

  /** @type {Color} Standard bright white. */
  static BRIGHT_WHITE = new Color({ name: 'brightWhite' });

  /**
   * Makes a color from a `FabricValue`, as a palette record gives it: a
   * string naming a standard color, a string `xterm<N>` naming the 256-color
   * index `<N>` (`0` through `255`, no leading zeros), a CSS-style
   * RGB string (`#` and three or six hex digits, case insensitive, three
   * digits each doubled), or a record with any of the keys `ansi16` (a name),
   * `xterm256` (an `xterm<N>` string), and `rgb` (an RGB string).
   *
   * @param {BaseFabricValue} value The value.
   * @returns {Color} The color.
   * @throws {FabrivalArgumentError} Thrown if the value is not a color.
   */
  static fromValue(value) {
    BaseFabricValue.mustBeValue(value);

    switch (value.typeName) {
      case 'string': {
        const text = value.value;

        const rgb   = Color.#rgbOfCss(text);
        const index = Color.#indexOfXterm(text);

        if (Color.NAMES.includes(text)) {
          return new Color({ name: text });
        } else if (index !== null) {
          return new Color({ index });
        } else if (rgb !== null) {
          return new Color({ rgb });
        }

        throw FabrivalArgumentError.invalidColor(
          `\`"${text}"\` is not a standard color name, an \`xterm<N>\` index,`
          + ' or an RGB value (`#` and three or six hex digits)');
      }

      case 'record': {
        const parts = {};

        for (const [key, member] of value.entries()) {
          switch (key) {
            case 'ansi16': {
              if ((member.typeName !== 'string')
                  || !Color.NAMES.includes(member.value)) {
                throw FabrivalArgumentError.invalidColor(
                  '`ansi16` must be a standard color name');
              }
              parts.name = member.value;
              break;
            }

            case 'xterm256': {
              const index = (member.typeName === 'string')
                ? Color.#indexOfXterm(member.value)
                : null;

              if (index === null) {
                throw FabrivalArgumentError.invalidColor(
                  '`xterm256` must be an `xterm<N>` index, `xterm0` through `xterm255`');
              }
              parts.index = index;
              break;
            }

            case 'rgb': {
              const rgb = (member.typeName === 'string')
                ? Color.#rgbOfCss(member.value)
                : null;

              if (rgb === null) {
                throw FabrivalArgumentError.invalidColor(
                  '`rgb` must be an RGB value (`#` and three or six hex digits)');
              }
              parts.rgb = rgb;
              break;
            }

            default: {
              throw FabrivalArgumentError.invalidColor(
                `unknown depth \`${key}\``);
            }
          }
        }

        if (Object.keys(parts).length === 0) {
          throw FabrivalArgumentError.invalidColor('no depth given');
        }

        return new Color(parts);
      }

      default: {
        throw FabrivalArgumentError.invalidColor(
          `a value of type \`${value.typeName}\` is not a color`);
      }
    }
  }

  /**
   * Gets the 256-color index an `xterm<N>` string names, if it is one.
   *
   * @param {string} text The text.
   * @returns {?number} The index, or `null` if the text is not of that form
   *   (`xterm` then a decimal `0` through `255` with no leading zero).
   */
  static #indexOfXterm(text) {
    const match = /^xterm(0|[1-9][0-9]{0,2})$/.exec(text);

    if (match === null) {
      return null;
    }

    const index = Number(match[1]);

    return (index <= 255) ? index : null;
  }

  /**
   * Parses a CSS-style RGB string, `#` followed by three or six hex digits
   * in either case, into six lowercase hex digits; three digits are each
   * doubled.
   *
   * @param {string} text The text.
   * @returns {?string} The six hex digits, or `null` if `text` is not an RGB
   *   string.
   */
  static #rgbOfCss(text) {
    const match = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(text);

    if (match === null) {
      return null;
    }

    const digits = match[1].toLowerCase();

    return (digits.length === 6)
      ? digits
      : [...digits].map((d) => d + d).join('');
  }

  /**
   * Splits an RGB hex string into its components.
   *
   * @param {string} rgb The hex digits.
   * @returns {Array<number>} The components.
   */
  static #componentsOf(rgb) {
    return [0, 2, 4].map((i) => parseInt(rgb.slice(i, i + 2), 16));
  }

  /**
   * Finds the indexed color nearest to an RGB value, among a range of
   * indices, by Euclidean distance in RGB; the lowest index wins a tie. The
   * brute-force search is the common approach, as in substack's `node-x256`
   * and Martin Garcia's `python-x256` (both MIT), which differ only in letting
   * a later equal match win.
   *
   * @param {string} rgb The hex digits.
   * @param {number} first The first index to consider.
   * @param {number} last The last index to consider.
   * @returns {number} The nearest index.
   */
  static #nearest(rgb, first, last) {
    const [r, g, b] = Color.#componentsOf(rgb);
    let   best      = first;
    let   bestDist  = Infinity;

    for (let i = first; i <= last; i++) {
      const [ir, ig, ib] = Color.#INDEXED[i];
      const dist = ((r - ir) ** 2) + ((g - ig) ** 2) + ((b - ib) ** 2);

      if (dist < bestDist) {
        best     = i;
        bestDist = dist;
      }
    }

    return best;
  }

  /**
   * Gets the xterm RGB value of an indexed color.
   *
   * @param {number} index The index.
   * @returns {string} The hex digits.
   */
  static #rgbOfIndex(index) {
    return Color.#INDEXED[index]
      .map((c) => c.toString(16).padStart(2, '0'))
      .join('');
  }

  static {
    Object.freeze(this);
  }
}
