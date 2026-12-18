import { BaseFabricValue, FabricSymbol } from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { SystemFlan } from '@this/flan-system';
import { DepthColor, Palette } from '@this/std-tty';

/**
 * What the `paletteOverrides` of a `--tty` option give: a palette override
 * for each color mode. Their record is either a palette record, which
 * overrides whichever mode is in effect, or a per-mode record,
 * `{ light: <palette>, dark: <palette> }` (either key may be left out), which
 * overrides each mode's palette with the one under its key and leaves a mode
 * with no key unchanged. The two forms are told apart by the keys: a
 * non-empty record whose keys are all among `light` and `dark` is a per-mode
 * record; any other record is a palette. A palette here is `fvi`'s own kind,
 * whose colors may each be given per depth ({@link DepthColor});
 * {@link #forMode} resolves them for the depth in force.
 */
export class PaletteOverride {
  /**
   * @type {?BaseFabricValue} The override for `light`, a palette record, or
   * `null` for none.
   */
  #light;

  /**
   * @type {?BaseFabricValue} The override for `dark`, a palette record, or
   * `null` for none.
   */
  #dark;

  /**
   * Constructs an instance.
   *
   * @param {?BaseFabricValue} light The override for `light`, a palette
   *   record, or `null` for none.
   * @param {?BaseFabricValue} dark The override for `dark`, likewise.
   * @throws {FlanArgError} Thrown if either is not a well-formed
   *   palette record.
   */
  constructor(light, dark) {
    // Each is read once here as the palette it is at some depth, which
    // finds whatever is wrong with it at any.
    for (const record of [light, dark]) {
      if (record !== null) {
        PaletteOverride.paletteOf(record, DepthColor.DEPTH_RGB);
      }
    }

    this.#light = light;
    this.#dark  = dark;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Gets the override for a color mode at a depth: the mode's override
   * record with each color resolved to the one color it is at the depth.
   *
   * @param {string} mode The mode, `light` or `dark`.
   * @param {string} depth The depth, one of `DepthColor.DEPTHS`.
   * @returns {?Palette} The override, or `null` for none.
   */
  forMode(mode, depth) {
    const record = this.recordForMode(mode);

    return (record === null)
      ? null
      : PaletteOverride.paletteOf(record, depth);
  }

  /**
   * Indicates whether the override for a color mode has an entry of the
   * given name (which no depth bears on).
   *
   * @param {string} mode The mode, `light` or `dark`.
   * @param {string} name The name: a span kind name or `default`.
   * @returns {boolean} `true` if there is an override with such an entry.
   */
  hasForMode(mode, name) {
    return this.forMode(mode, DepthColor.DEPTH_RGB)?.has(name) ?? false;
  }

  /**
   * Gets the override record for a color mode, as given: its colors are not
   * resolved for a depth.
   *
   * @param {string} mode The mode, `light` or `dark`.
   * @returns {?BaseFabricValue} The override record, or `null` for none.
   */
  recordForMode(mode) {
    switch (mode) {
      case 'light': {
        return this.#light;
      }

      case 'dark': {
        return this.#dark;
      }

      default: {
        throw FlanArgError.mustBeOneOf(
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
   * Makes an instance from the record value which `paletteOverrides`
   * gives, in either form.
   *
   * @param {BaseFabricValue} value The record.
   * @returns {PaletteOverride} The override.
   * @throws {FlanArgError} Thrown if the value is not a well-formed
   *   palette record or per-mode record.
   */
  static fromValue(value) {
    BaseFabricValue.mustBeValue(value);

    if (value.typeName !== 'record') {
      throw FlanArgError.mustBeOfClasses('palette', ['Record']);
    }

    const keys    = [...value.entries()].map(([key]) => key);
    const perMode = (keys.length !== 0)
      && keys.some((key) => PaletteOverride.MODE_KEYS.includes(key));

    if (!perMode) {
      return new PaletteOverride(value, value);
    }

    const stray = keys.find((key) => !PaletteOverride.MODE_KEYS.includes(key));

    if (stray !== undefined) {
      throw FlanArgError.mixedPaletteRecord(stray);
    }

    const palettes = { light: null, dark: null };

    for (const [key, member] of value.entries()) {
      try {
        PaletteOverride.paletteOf(member, DepthColor.DEPTH_RGB);
        palettes[key] = member;
      } catch (e) {
        if (e instanceof FlanArgError) {
          throw FlanArgError.inPaletteMode(key, e);
        }
        throw e;
      }
    }

    return new PaletteOverride(palettes.light, palettes.dark);
  }

  /**
   * Reads a palette record of `fvi`'s kind as the palette it is at a depth:
   * resolves its colors with `core:tty`'s `resolvePalette()`, as a program
   * would (it is written in Flan), and reads the result as a palette.
   *
   * @param {BaseFabricValue} record The palette record.
   * @param {string} depth The depth, one of `DepthColor.DEPTHS`.
   * @returns {Palette} The palette.
   * @throws {FlanArgError} Thrown if the record is not a well-formed
   *   palette record, saying what is wrong with it.
   */
  static paletteOf(record, depth) {
    BaseFabricValue.mustBeValue(record);

    if (record.typeName !== 'record') {
      throw FlanArgError.mustBeOfClasses('palette', ['Record']);
    }

    const resolve = /** @type {*} */ (
      SystemFlan.coreSource('tty').getElseNull('resolvePalette'));
    let   resolved;

    try {
      resolved = resolve.call([record, new FabricSymbol(depth)]);
    } catch (e) {
      // What is wrong with the record, as the problem of its argument says.
      const facts = (e instanceof FlanRuntimeError)
        ? e.value?.problem?.payload
        : null;
      const why   = facts?.getElseNull?.('why')?.value ?? null;

      if (why !== null) {
        throw new FlanArgError(why);
      }

      throw e;
    }

    return Palette.fromValue(resolved);
  }

  static {
    Object.freeze(this);
  }
}
