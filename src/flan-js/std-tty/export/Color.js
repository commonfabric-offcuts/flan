import { BaseFabricValue, FabricString } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { IdentifierUtil, MessageText } from '@this/text-syntax';

/**
 * A color for styled output: exactly one color, in one of the three forms a
 * terminal takes, which is the form it is written in. A color is one of the
 * sixteen standard terminal colors, by name; or one of the 256 indexed
 * colors, by index; or an RGB value. Nothing is derived from one form to
 * another: the renderer writes a color as it was given. The statics are the
 * sixteen standard colors.
 */
export class Color {
  /** @type {?string} The standard color's name, for that form. */
  #name;

  /** @type {?number} The 256-color index, for that form. */
  #index;

  /** @type {?string} The RGB value, six lowercase hex digits, for that form. */
  #rgb;

  /**
   * Constructs an instance.
   *
   * @param {object} parts The color, as exactly one of: `name` (one of
   *   {@link Color.NAMES}), `index` (`0` through `255`), or `rgb` (six hex
   *   digits).
   */
  constructor(parts) {
    const { name = null, index = null, rgb = null } = parts;
    const count =
      [name, index, rgb].filter((part) => part !== null).length;

    if ((name !== null) && !Color.NAMES.includes(name)) {
      throw FlanArgError.unknownColorName(name);
    } else if ((index !== null)
        && (!Number.isInteger(index) || (index < 0) || (index > 255))) {
      throw FlanArgError.invalidColor('a 256-color index is an integer 0 through 255');
    } else if ((rgb !== null)
        && ((typeof rgb !== 'string') || !/^[0-9a-fA-F]{6}$/.test(rgb))) {
      throw FlanArgError.invalidColor('an RGB value is six hex digits');
    } else if (count !== 1) {
      throw FlanArgError.invalidColor(
        'a color is exactly one of a name, an index, and an RGB value');
    }

    this.#name  = name;
    this.#index = index;
    this.#rgb   = rgb?.toLowerCase() ?? null;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {string} The form of this color, which is how it is written:
   * {@link Color.FORM_ANSI16}, {@link Color.FORM_XTERM256}, or
   * {@link Color.FORM_RGB}.
   */
  get form() {
    if (this.#name !== null) {
      return Color.FORM_ANSI16;
    } else if (this.#index !== null) {
      return Color.FORM_XTERM256;
    }

    return Color.FORM_RGB;
  }

  /** @returns {?number} The 256-color index, or `null` in another form. */
  get index() {
    return this.#index;
  }

  /**
   * @returns {?string} The standard color's name, or `null` in another form.
   */
  get name() {
    return this.#name;
  }

  /**
   * @returns {?string} The RGB value, six lowercase hex digits, or `null` in
   * another form.
   */
  get rgb() {
    return this.#rgb;
  }

  /**
   * Gets the SGR parameters which select this color, as a foreground or as
   * a background: a standard color's own code (`30` through `37` and `90`
   * through `97`, and ten more for a background); `38;5;<index>` (`48` for a
   * background) for an indexed color; and `38;2;<r>;<g>;<b>` (likewise) for
   * an RGB value.
   *
   * @param {boolean} foreground Whether it is the foreground (else the
   *   background).
   * @returns {Array<number>} The parameters.
   */
  sgrParams(foreground) {
    if (this.#name !== null) {
      const i    = Color.NAMES.indexOf(this.#name);
      const code = (i < 8) ? (30 + i) : (90 + i - 8);

      return [foreground ? code : (code + 10)];
    } else if (this.#index !== null) {
      return [foreground ? 38 : 48, 5, this.#index];
    }

    const rgb = /** @type {string} */ (this.#rgb);

    return [
      foreground ? 38 : 48, 2,
      ...[0, 2, 4].map((i) => parseInt(rgb.slice(i, i + 2), 16))
    ];
  }

  /**
   * Converts this color to a value which {@link Color.fromValue} makes the
   * same color from: the string that names it in its form.
   *
   * @returns {FabricString} The value.
   */
  toValue() {
    if (this.#name !== null) {
      return new FabricString(this.#name);
    } else if (this.#index !== null) {
      return new FabricString(`xterm${this.#index}`);
    }

    return new FabricString(`#${this.#rgb}`);
  }

  //
  // Static members
  //

  /** @type {string} Form name: one of the sixteen standard colors. */
  static FORM_ANSI16 = 'ansi16';

  /** @type {string} Form name: one of the 256 indexed colors. */
  static FORM_XTERM256 = 'xterm256';

  /** @type {string} Form name: an RGB value. */
  static FORM_RGB = 'rgb';

  /**
   * @type {ReadonlyArray<string>} The sixteen standard color names, in the
   * order of their codes: the eight normal ones, then the eight bright ones.
   */
  static NAMES = Object.freeze([
    'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
    'brightBlack', 'brightRed', 'brightGreen', 'brightYellow',
    'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'
  ]);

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
   * index `<N>` (`0` through `255`, no leading zeros), or a CSS-style
   * RGB string (`#` and three or six hex digits, case insensitive, three
   * digits each doubled). The string's form is the color's.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {Color} The color.
   * @throws {FlanArgError} Thrown if the value is not a color.
   */
  static fromValue(value) {
    BaseFabricValue.mustBeValue(value);

    if (value.typeName !== 'string') {
      throw FlanArgError.invalidColor(
        `must be one color, as a string; got a value of class`
        + ` \`${IdentifierUtil.loneNameTextOf(value.className)}\``);
    }

    const text  = /** @type {*} */ (value).text;
    const rgb   = Color.#rgbOfCss(text);
    const index = Color.#indexOfXterm(text);

    if (Color.NAMES.includes(text)) {
      return new Color({ name: text });
    } else if (index !== null) {
      return new Color({ index });
    } else if (rgb !== null) {
      return new Color({ rgb });
    }

    throw FlanArgError.invalidColor(
      `\`"${MessageText.contentOf(text)}"\` is not a standard color name,`
      + ' an `xterm<N>` index, or an RGB value (`#` and three or six hex'
      + ' digits)');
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

  static {
    Object.freeze(this);
  }
}
