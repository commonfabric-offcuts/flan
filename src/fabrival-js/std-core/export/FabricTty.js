import { Fval1Stringifier } from '@this/codec-fval1';
import {
  BaseFabricValue, FabricInstance, FabricRecord, FabricSymbol
} from '@this/data-model';
import { FabrivalArgError, FabrivalRuntimeError } from '@this/error';
import {
  ColorLuma, DefaultPalette, DepthColor, PaletteRecord
} from '@this/std-tty';

/**
 * The runtime library's `core.tty`: what a program needs to choose a palette
 * for a terminal as `fvi` does, natively implemented. Its payload is a
 * record with `defaultPalettes`, the default palette records by color mode,
 * `{ light, dark }`; its methods resolve a depth-aware palette record's
 * colors for a depth (`resolvePalette`), lay one palette record over another
 * (`overlayPalette`), and judge a background color light or dark
 * (`modeOf`). It is an `instance` tagged {@link FabricTty.TAG}, in the
 * `core.` namespace; like `core`, it is a runtime value, not a type of its
 * own: data, with no `iota`. The one instance, {@link FabricTty.INSTANCE},
 * is shared by every vat.
 */
export class FabricTty extends FabricInstance {
  /**
   * Constructs the instance. Only {@link FabricTty.INSTANCE} is made.
   */
  constructor() {
    super(FabricTty.TAG, new FabricRecord([
      ['defaultPalettes', FabricTty.#DEFAULT_PALETTES]
    ]));
  }

  //
  // Instance members
  //

  /**
   * @returns {FabricRecord} The model method `get defaultPalettes`: the
   * default palette records, `{ light, dark }`.
   */
  ['_model_get defaultPalettes']() {
    return FabricTty.#DEFAULT_PALETTES;
  }

  /**
   * The model method `modeOf`: the color mode, `@light` or `@dark`, which
   * suits a background of a color, by its luma.
   *
   * @param {BaseFabricValue} color The color, as a palette record gives
   *   one: one color in any form, or a record of colors per depth.
   * @returns {FabricSymbol} The mode.
   */
  _model_modeOf(color) {
    BaseFabricValue.mustBeValue(color);

    const name = 'modeOf';

    if ((color.typeName !== 'string') && (color.typeName !== 'record')) {
      throw FabrivalRuntimeError.methodArgType(
        name, 1, ['string', 'record'], color.typeName);
    }

    const mode = FabricTty.#withArgProblems(name, 1, 'a color',
      () => ColorLuma.modeOfValue(color));

    return /** @type {FabricSymbol} */ (FabricTty.#MODE_SYMBOLS.get(mode));
  }

  /**
   * The model method `overlayPalette`: one palette record laid over another,
   * name by name and property by property.
   *
   * @param {BaseFabricValue} palette The base palette record.
   * @param {BaseFabricValue} overrides The overriding palette record.
   * @returns {FabricRecord} The combined palette record.
   */
  _model_overlayPalette(palette, overrides) {
    const name = 'overlayPalette';

    FabricTty.#paletteArg(name, 1, palette);
    FabricTty.#paletteArg(name, 2, overrides);

    return PaletteRecord.overlay(palette, overrides);
  }

  /**
   * The model method `resolvePalette`: a palette record with each color
   * replaced by the one color it is at a depth.
   *
   * @param {BaseFabricValue} palette The palette record.
   * @param {BaseFabricValue} depth The depth, a symbol: `@ansi16`,
   *   `@xterm256`, or `@rgb`.
   * @returns {BaseFabricValue} The resolved palette record.
   */
  _model_resolvePalette(palette, depth) {
    const name = 'resolvePalette';

    FabricTty.#paletteArg(name, 1, palette);
    BaseFabricValue.mustBeValue(depth);

    if (!(depth instanceof FabricSymbol)) {
      throw FabrivalRuntimeError.methodArgType(
        name, 2, 'symbol', depth.typeName);
    } else if (!DepthColor.DEPTHS.includes(depth.string)) {
      throw FabrivalRuntimeError.methodArgValue(name, 2,
        FabricTty.#DEPTHS_TEXT,
        `\`${Fval1Stringifier.stringify(depth, Fval1Stringifier.COMPACT)}\``);
    }

    return DepthColor.resolvePalette(palette, depth.string);
  }

  //
  // Static members
  //

  /**
   * @type {FabricRecord} The default palette records, `{ light, dark }`.
   */
  static #DEFAULT_PALETTES = new FabricRecord([
    ['light', DefaultPalette.LIGHT],
    ['dark',  DefaultPalette.DARK]
  ]);

  /** @type {string} The depths, as an argument error states them. */
  static #DEPTHS_TEXT =
    DepthColor.DEPTHS.map((d, i, all) =>
      `${(i === (all.length - 1)) ? 'or ' : ''}\`@${d}\``).join(', ');

  /** @type {Map<string, FabricSymbol>} The modes, as symbols. */
  static #MODE_SYMBOLS = new Map(
    ColorLuma.MODES.map((m) => [m, new FabricSymbol(m)]));

  /**
   * @type {FabricSymbol} The tag, `@core.Tty`: in the `core.` namespace,
   * with no version, since it is not for interchange.
   */
  static TAG = new FabricSymbol('core.Tty');

  /** @type {FabricTty} The one instance. */
  static INSTANCE = new FabricTty();

  /**
   * Checks a palette record argument.
   *
   * @param {string} name The method name.
   * @param {number} index The argument's position, 1-based.
   * @param {BaseFabricValue} value The argument.
   */
  static #paletteArg(name, index, value) {
    BaseFabricValue.mustBeValue(value);

    if (value.typeName !== 'record') {
      throw FabrivalRuntimeError.methodArgType(
        name, index, 'record', value.typeName);
    }

    FabricTty.#withArgProblems(name, index, 'a palette record',
      () => PaletteRecord.check(value));
  }

  /**
   * Calls a function, turning an argument error it throws into the runtime
   * error about a method's argument which that error's message explains.
   *
   * @template T
   * @param {string} name The method name.
   * @param {number} index The argument's position, 1-based.
   * @param {string} expected What the argument must be.
   * @param {function(): T} func The function.
   * @returns {T} What the function returns.
   */
  static #withArgProblems(name, index, expected, func) {
    try {
      return func();
    } catch (e) {
      if (e instanceof FabrivalArgError) {
        throw FabrivalRuntimeError.methodArgProblem(
          name, index, expected, e.message);
      }
      throw e;
    }
  }

  static {
    // Deliberately not registered: this is an `instance`, not a type.
    Object.freeze(this);
  }
}
