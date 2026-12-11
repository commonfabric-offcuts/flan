import { Fval1Stringifier } from '@this/codec-fval1';
import {
  BaseFabricValue, FabricFunction, FabricRecord, FabricSymbol, IotaFactory
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import {
  ColorLuma, DefaultPalette, DepthColor, PaletteRecord
} from '@this/std-tty';

/**
 * The terminal palettes and the functions on them, natively implemented:
 * what the import source `core:tty` holds ({@link FabricTty.RECORD}), which
 * a program needs to choose a palette for a terminal as `fvi` does. The
 * record holds `defaultPalettes`, the default palette records by color mode,
 * `{ light, dark }`; and three functions: `resolvePalette`, which resolves a
 * depth-aware palette record's colors for a depth; `overlayPalette`, which
 * lays one palette record over another; and `modeOf`, which judges a
 * background color light or dark. Each function is a built-in object,
 * shared by every vat, with a sequence number of its own (see "Built-in
 * objects' sequence numbers" in the implementation notes).
 */
export class FabricTty {
  // @defaultConstructor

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
   * @type {FabricRecord} What `core:tty` holds: `defaultPalettes`, and the
   * functions `modeOf`, `overlayPalette`, and `resolvePalette`.
   */
  static RECORD = new FabricRecord([
    ['defaultPalettes', FabricTty.#DEFAULT_PALETTES],
    ['modeOf',
      FabricTty.#functionOf('modeOf', -19n, 1, FabricTty.#modeOf)],
    ['overlayPalette', FabricTty.#functionOf(
      'overlayPalette', -20n, 2, FabricTty.#overlayPalette)],
    ['resolvePalette', FabricTty.#functionOf(
      'resolvePalette', -21n, 2, FabricTty.#resolvePalette)]
  ]);

  /**
   * The function `modeOf`: the color mode, `@light` or `@dark`, which
   * suits a background of a color, by its luma.
   *
   * @param {BaseFabricValue} color The color, as a palette record gives
   *   one: one color in any form, or a record of colors per depth.
   * @returns {FabricSymbol} The mode.
   */
  static #modeOf(color) {
    BaseFabricValue.mustBeValue(color);

    const name = 'modeOf';

    if ((color.typeName !== 'string') && (color.typeName !== 'record')) {
      throw FlanRuntimeError.methodArgType(
        name, 1, ['string', 'record'], color.typeName);
    }

    const mode = FabricTty.#withArgProblems(name, 1, 'a color',
      () => ColorLuma.modeOfValue(color));

    return /** @type {FabricSymbol} */ (FabricTty.#MODE_SYMBOLS.get(mode));
  }

  /**
   * The function `overlayPalette`: one palette record laid over another,
   * name by name and property by property.
   *
   * @param {BaseFabricValue} palette The base palette record.
   * @param {BaseFabricValue} overrides The overriding palette record.
   * @returns {FabricRecord} The combined palette record.
   */
  static #overlayPalette(palette, overrides) {
    const name = 'overlayPalette';

    FabricTty.#paletteArg(name, 1, palette);
    FabricTty.#paletteArg(name, 2, overrides);

    return PaletteRecord.overlay(palette, overrides);
  }

  /**
   * The function `resolvePalette`: a palette record with each color
   * replaced by the one color it is at a depth.
   *
   * @param {BaseFabricValue} palette The palette record.
   * @param {BaseFabricValue} depth The depth, a symbol: `@ansi16`,
   *   `@xterm256`, or `@rgb`.
   * @returns {BaseFabricValue} The resolved palette record.
   */
  static #resolvePalette(palette, depth) {
    const name = 'resolvePalette';

    FabricTty.#paletteArg(name, 1, palette);
    BaseFabricValue.mustBeValue(depth);

    if (!(depth instanceof FabricSymbol)) {
      throw FlanRuntimeError.methodArgType(
        name, 2, 'symbol', depth.typeName);
    } else if (!DepthColor.DEPTHS.includes(depth.string)) {
      throw FlanRuntimeError.methodArgValue(name, 2,
        FabricTty.#DEPTHS_TEXT,
        `\`${Fval1Stringifier.stringify(depth, Fval1Stringifier.COMPACT)}\``);
    }

    return DepthColor.resolvePalette(palette, depth.string);
  }

  /**
   * Makes one of the functions: a built-in object, whose argument errors
   * are worded as errors of a call of the function (`modeOf()`), not of a
   * method.
   *
   * @param {string} name The function's name.
   * @param {bigint} sequence Its `iota`'s sequence number.
   * @param {number} arity How many arguments it takes.
   * @param {function(...BaseFabricValue): BaseFabricValue} impl What it
   *   does, which throws its argument errors worded as a method's.
   * @returns {FabricFunction} The function.
   */
  static #functionOf(name, sequence, arity, impl) {
    return new FabricFunction(IotaFactory.builtIn(sequence, name), arity,
      (/** @type {Array<BaseFabricValue>} */ ...args) => {
        try {
          return impl(...args);
        } catch (e) {
          throw FlanRuntimeError.forFunction(e, name);
        }
      });
  }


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
      throw FlanRuntimeError.methodArgType(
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
      if (e instanceof FlanArgError) {
        throw FlanRuntimeError.methodArgProblem(
          name, index, expected, e.message);
      }
      throw e;
    }
  }

  static {
    Object.freeze(this);
  }
}
