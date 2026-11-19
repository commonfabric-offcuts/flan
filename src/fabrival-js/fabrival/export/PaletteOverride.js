import { BaseFabricValue } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';
import { Palette } from '@this/output';

/**
 * What a `--tty-color-palette` option gives: a palette override for each
 * color mode. The option's record is either a palette record, which
 * overrides whichever mode is in effect, or a per-mode record,
 * `{ light: <palette>, dark: <palette> }` (either key may be left out), which
 * overrides each mode's palette with the one under its key and leaves a mode
 * with no key unchanged. The two forms are told apart by the keys: a
 * non-empty record whose keys are all among `light` and `dark` is a per-mode
 * record; any other record is a palette.
 */
export class PaletteOverride {
  /** @type {?Palette} The override for `light`, or `null` for none. */
  #light;

  /** @type {?Palette} The override for `dark`, or `null` for none. */
  #dark;

  /**
   * Constructs an instance.
   *
   * @param {?Palette} light The override for `light`, or `null` for none.
   * @param {?Palette} dark The override for `dark`, or `null` for none.
   */
  constructor(light, dark) {
    if ((light !== null) && !(light instanceof Palette)) {
      throw FabrivalArgumentError.mustBeOneOf('light', ['Palette', 'null']);
    } else if ((dark !== null) && !(dark instanceof Palette)) {
      throw FabrivalArgumentError.mustBeOneOf('dark', ['Palette', 'null']);
    }

    this.#light = light;
    this.#dark  = dark;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {?Palette} The override for `dark`, or `null` for none. */
  get dark() {
    return this.#dark;
  }

  /** @returns {?Palette} The override for `light`, or `null` for none. */
  get light() {
    return this.#light;
  }

  /**
   * Gets the override for a color mode.
   *
   * @param {string} mode The mode, `light` or `dark`.
   * @returns {?Palette} The override, or `null` for none.
   */
  forMode(mode) {
    switch (mode) {
      case 'light': {
        return this.#light;
      }

      case 'dark': {
        return this.#dark;
      }

      default: {
        throw FabrivalArgumentError.mustBeOneOf(
          'mode', [...PaletteOverride.MODE_KEYS]);
      }
    }
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} The keys of a per-mode record. */
  static MODE_KEYS = Object.freeze(['light', 'dark']);

  /**
   * Makes an instance from the record value a `--tty-color-palette` option
   * gives, in either form.
   *
   * @param {BaseFabricValue} value The record.
   * @returns {PaletteOverride} The override.
   * @throws {FabrivalArgumentError} Thrown if the value is not a well-formed
   *   palette record or per-mode record.
   */
  static fromValue(value) {
    BaseFabricValue.mustBeValue(value);

    if (value.typeName !== 'record') {
      throw FabrivalArgumentError.mustBe('palette', 'record');
    }

    const keys    = [...value.entries()].map(([key]) => key);
    const perMode = (keys.length !== 0)
      && keys.some((key) => PaletteOverride.MODE_KEYS.includes(key));

    if (!perMode) {
      const palette = Palette.fromValue(value);
      return new PaletteOverride(palette, palette);
    }

    const stray = keys.find((key) => !PaletteOverride.MODE_KEYS.includes(key));

    if (stray !== undefined) {
      throw FabrivalArgumentError.mixedPaletteRecord(stray);
    }

    const palettes = { light: null, dark: null };

    for (const [key, member] of value.entries()) {
      try {
        palettes[key] = Palette.fromValue(member);
      } catch (e) {
        if (e instanceof FabrivalArgumentError) {
          throw FabrivalArgumentError.inPaletteMode(key, e);
        }
        throw e;
      }
    }

    return new PaletteOverride(palettes.light, palettes.dark);
  }

  static {
    Object.freeze(this);
  }
}
