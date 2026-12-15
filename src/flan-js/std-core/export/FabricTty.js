import {
  BaseFabricValue, FabricFunction, FabricRecord, FabricSymbol, IotaFactory
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { ColorLuma, DefaultPalette } from '@this/std-tty';

/**
 * The built-in members of the import source `core:tty` ({@link
 * FabricTty.RECORD}), what a program needs to choose a palette for a
 * terminal as `fvi` does: `defaultPalettes`, the default palette records by
 * color mode, `{ light, dark }`; and `modeOf`, which judges a background
 * color light or dark, a built-in object, shared by every vat, with a
 * sequence number of its own (see "Built-in objects' sequence numbers" in
 * the implementation notes). The source's other members, `resolvePalette`
 * and `overlayPalette`, are written in Flan (system Flan's `core/tty.flan`),
 * and each vat makes its own.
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

  /** @type {Map<string, FabricSymbol>} The modes, as symbols. */
  static #MODE_SYMBOLS = new Map(
    ColorLuma.MODES.map((m) => [m, new FabricSymbol(m)]));

  /**
   * @type {FabricRecord} The built-in members of `core:tty`:
   * `defaultPalettes`, and the function `modeOf`.
   */
  static RECORD = new FabricRecord([
    ['defaultPalettes', FabricTty.#DEFAULT_PALETTES],
    ['modeOf',
      FabricTty.#functionOf('modeOf', -19n, 1, FabricTty.#modeOf)]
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
      throw FlanRuntimeError.methodArgClass(
        name, 1, ['String', 'Record'], color.className);
    }

    const mode = FabricTty.#withArgProblems(name, 1, 'a color',
      () => ColorLuma.modeOfValue(color));

    return /** @type {FabricSymbol} */ (FabricTty.#MODE_SYMBOLS.get(mode));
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
