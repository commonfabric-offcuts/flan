import { BaseFabricValue, FabricRecord } from '@this/data-model';
import { FabrivalArgError } from '@this/error';

import { Color } from '#x/Color';

/**
 * A color as a depth-aware palette (`fvi`'s, and `core.tty`'s) gives one:
 * known at each of the three depths a terminal may be colored at, of which
 * {@link #atDepth} yields the one color to write. It may be given at any one
 * depth or at several; a depth not given is derived from the most precise
 * one that is, by the rules the manual's `fvi/fvi-tty.md` states (the xterm
 * tables upward, the nearest color downward). This is policy for whoever
 * chooses a palette: what prints (a data format's `write()`) takes each
 * color as exactly one, and derives nothing.
 */
export class DepthColor {
  /** @type {string} The standard color's name, at depth `ansi16`. */
  #name;

  /** @type {number} The 256-color index, at depth `xterm256`. */
  #index;

  /** @type {string} The RGB value, six lowercase hex digits, at `rgb`. */
  #rgb;

  /**
   * Constructs an instance.
   *
   * @param {object} parts The parts, at least one of: `name` (one of
   *   `Color.NAMES`), `index` (`0` through `255`), and `rgb` (six hex
   *   digits). A part not given is derived from the most precise one given:
   *   `rgb`, then `index`, then `name`.
   */
  constructor(parts) {
    const { name = null, index = null, rgb = null } = parts;

    // Each part is checked as the color it is in its own form.
    if (name !== null) {
      new Color({ name });
    }

    if (index !== null) {
      new Color({ index });
    }

    if (rgb !== null) {
      new Color({ rgb });
    }

    if ((name === null) && (index === null) && (rgb === null)) {
      throw FabrivalArgError.invalidColor('no depth given');
    }

    let finalRgb = rgb?.toLowerCase() ?? null;

    if (finalRgb === null) {
      finalRgb = (index !== null)
        ? DepthColor.#rgbOfIndex(index)
        : DepthColor.#rgbOfIndex(Color.NAMES.indexOf(name));
    }

    const finalIndex = index ?? (((rgb === null) && (name !== null))
      ? Color.NAMES.indexOf(name)
      : DepthColor.#nearest(finalRgb, 16, 255));
    const finalName =
      name ?? Color.NAMES[DepthColor.#nearest(finalRgb, 0, 15)];

    this.#name  = finalName;
    this.#index = finalIndex;
    this.#rgb   = finalRgb;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {{ r: number, g: number, b: number }} The color's RGB
   * components, each 0 through 255, as given or derived (the value at depth
   * {@link DepthColor.DEPTH_RGB}).
   */
  get components() {
    const [r, g, b] = DepthColor.#componentsOf(this.#rgb);

    return { r, g, b };
  }

  /**
   * Gets the one color this is at a depth, which is what gets written there.
   *
   * @param {string} depth The depth, one of {@link DepthColor.DEPTHS}.
   * @returns {Color} The color, in the form of that depth.
   */
  atDepth(depth) {
    switch (depth) {
      case DepthColor.DEPTH_ANSI16: {
        return new Color({ name: this.#name });
      }

      case DepthColor.DEPTH_XTERM256: {
        return new Color({ index: this.#index });
      }

      case DepthColor.DEPTH_RGB: {
        return new Color({ rgb: this.#rgb });
      }

      default: {
        throw FabrivalArgError.mustBeOneOf(
          'depth', [...DepthColor.DEPTHS]);
      }
    }
  }

  //
  // Static members
  //

  /** @type {string} Depth name: the sixteen standard colors. */
  static DEPTH_ANSI16 = Color.FORM_ANSI16;

  /** @type {string} Depth name: the 256-color palette. */
  static DEPTH_XTERM256 = Color.FORM_XTERM256;

  /** @type {string} Depth name: 24-bit RGB. */
  static DEPTH_RGB = Color.FORM_RGB;

  /** @type {ReadonlyArray<string>} All the depth names. */
  static DEPTHS = Object.freeze([
    DepthColor.DEPTH_ANSI16, DepthColor.DEPTH_XTERM256, DepthColor.DEPTH_RGB
  ]);

  /**
   * @type {ReadonlyArray<string>} The keys of a style record whose values
   * are colors.
   */
  static #COLOR_KEYS = Object.freeze(['color', 'background']);

  /**
   * @type {ReadonlyArray<string>} The xterm RGB values of the sixteen
   * standard colors, in name order: xterm's default `color0` through
   * `color15` resources (its `XTerm-col.ad`), X11 color names, at the values
   * X11's `rgb.txt` gives them.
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
      return DepthColor.#componentsOf(DepthColor.#STANDARD_RGB[i]);
    } else if (i < 232) {
      const n = i - 16;
      return [
        DepthColor.#CUBE_LEVELS[Math.floor(n / 36)],
        DepthColor.#CUBE_LEVELS[Math.floor(n / 6) % 6],
        DepthColor.#CUBE_LEVELS[n % 6]
      ];
    } else {
      const gray = 8 + ((i - 232) * 10);
      return [gray, gray, gray];
    }
  });

  /**
   * Makes a color from a `FabricValue`, as a depth-aware palette record
   * gives it: a string which is one color (as `Color.fromValue()` takes it:
   * a standard color's name, an `xterm<N>` index, or an RGB string), given
   * at the depth of its form; or a record with any of the keys `ansi16` (a
   * name), `xterm256` (an `xterm<N>` string), and `rgb` (an RGB string),
   * given at each of those.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {DepthColor} The color.
   * @throws {FabrivalArgError} Thrown if the value is not a color.
   */
  static fromValue(value) {
    BaseFabricValue.mustBeValue(value);

    switch (value.typeName) {
      case 'string': {
        return DepthColor.#of(Color.fromValue(value));
      }

      case 'record': {
        const parts   = {};
        const entries = /** @type {Iterable<[string, *]>} */ (
          /** @type {*} */ (value).entries());

        for (const [key, member] of entries) {
          const color = DepthColor.#colorElseNull(member);

          switch (key) {
            case DepthColor.DEPTH_ANSI16: {
              if (color?.form !== Color.FORM_ANSI16) {
                throw FabrivalArgError.invalidColor(
                  '`ansi16` must be a standard color name');
              }
              parts.name = color.name;
              break;
            }

            case DepthColor.DEPTH_XTERM256: {
              if (color?.form !== Color.FORM_XTERM256) {
                throw FabrivalArgError.invalidColor(
                  '`xterm256` must be an `xterm<N>` index, `xterm0` through `xterm255`');
              }
              parts.index = color.index;
              break;
            }

            case DepthColor.DEPTH_RGB: {
              if (color?.form !== Color.FORM_RGB) {
                throw FabrivalArgError.invalidColor(
                  '`rgb` must be an RGB value (`#` and three or six hex digits)');
              }
              parts.rgb = color.rgb;
              break;
            }

            default: {
              throw FabrivalArgError.invalidColor(
                `unknown depth \`${key}\``);
            }
          }
        }

        if (Object.keys(parts).length === 0) {
          throw FabrivalArgError.invalidColor('no depth given');
        }

        return new DepthColor(parts);
      }

      default: {
        throw FabrivalArgError.invalidColor(
          `a value of type \`${value.typeName}\` is not a color`);
      }
    }
  }

  /**
   * Resolves the colors of a palette record for a depth: makes the palette
   * record which is the given one with each color (the `color` and the
   * `background` of each style record) replaced by the one color it is at
   * the depth, written as `Color#toValue()` writes it. Everything else in
   * the record is passed on as it is, a `null` in place of a color or of a
   * style record included, and is for whoever reads the result as a palette
   * (`Palette.fromValue()`) to judge.
   *
   * @param {BaseFabricValue} value The palette record.
   * @param {string} depth The depth, one of {@link DepthColor.DEPTHS}.
   * @returns {BaseFabricValue} The resolved record, or the value itself if
   *   it is not a record.
   * @throws {FabrivalArgError} Thrown if a color in the record is not a
   *   color.
   */
  static resolvePalette(value, depth) {
    BaseFabricValue.mustBeValue(value);

    if (!DepthColor.DEPTHS.includes(depth)) {
      throw FabrivalArgError.mustBeOneOf('depth', [...DepthColor.DEPTHS]);
    } else if (value.typeName !== 'record') {
      return value;
    }

    const kinds = /** @type {Iterable<[string, *]>} */ (
      /** @type {*} */ (value).entries());
    const result = [];

    for (const [kind, style] of kinds) {
      if (style.typeName !== 'record') {
        result.push([kind, style]);
        continue;
      }

      const members = [];

      for (const [key, member] of style.entries()) {
        const isColor = DepthColor.#COLOR_KEYS.includes(key)
          && (member.typeName !== 'null');

        members.push([key, isColor
          ? DepthColor.fromValue(member).atDepth(depth).toValue()
          : member]);
      }

      result.push([kind, new FabricRecord(members)]);
    }

    return new FabricRecord(result);
  }

  /**
   * Makes the color which is given at one depth, that of a color's form.
   *
   * @param {Color} color The color.
   * @returns {DepthColor} The color, known at every depth.
   */
  static #of(color) {
    switch (color.form) {
      case Color.FORM_ANSI16: {
        return new DepthColor({ name: color.name });
      }

      case Color.FORM_XTERM256: {
        return new DepthColor({ index: color.index });
      }

      default: {
        return new DepthColor({ rgb: color.rgb });
      }
    }
  }

  /**
   * Reads a value as one color, if it is one.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {?Color} The color, or `null` if the value is not one.
   */
  static #colorElseNull(value) {
    if (value.typeName !== 'string') {
      return null;
    }

    try {
      return Color.fromValue(value);
    } catch (e) {
      if (e instanceof FabrivalArgError) {
        return null;
      }
      throw e;
    }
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
    const [r, g, b] = DepthColor.#componentsOf(rgb);
    let   best      = first;
    let   bestDist  = Infinity;

    for (let i = first; i <= last; i++) {
      const [ir, ig, ib] = DepthColor.#INDEXED[i];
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
    return DepthColor.#INDEXED[index]
      .map((c) => c.toString(16).padStart(2, '0'))
      .join('');
  }

  static {
    Object.freeze(this);
  }
}
