import {
  FabricBoolean, FabricClass, FabricObject, FabricString
} from '@this/data-model';
import { FlanArgError } from '@this/error';

/** @typedef {import('@this/data-model').FabricIota} FabricIota */

/**
 * @typedef {{ isPresent: () => boolean,
 * queryBackground: () => ?{ r: number, g: number, b: number } }}
 * TerminalFacility What the terminal object reaches the controlling
 * terminal through, which the host supplies: `isPresent()`, whether the
 * process has a controlling terminal (for a host on a POSIX system, whether
 * `/dev/tty` can be opened, which is the background query's own first
 * step); and `queryBackground()`, which asks the controlling terminal for
 * its background color, giving it as 8-bit components, or `null` for no
 * answer. Neither ever throws.
 */

/**
 * The terminal object, per the manual's page on `Terminal`: an `object` of
 * class `Terminal`, which is the program's access to the controlling terminal.
 * It is a capability, as the streams and the file system are, but unlike them
 * every vat has one, whether or not the host gives it a terminal to reach: a
 * vat with none (or whose host's facility reports none) has a terminal object
 * which reports that there is no terminal, so that a program has one case to
 * handle, not two.
 *
 * Its getter `isPresent` is whether there is a controlling terminal, fixed the
 * first time it is read; its method `queryBackground` asks that terminal for
 * its background color, as a string `"#rrggbb"`, or `void` for no answer. This
 * object does not judge whether the color is light or dark; `core:tty`'s
 * `modeOf()` does.
 */
export class FabricTerminal extends FabricObject {
  /**
   * @type {?TerminalFacility} How the controlling terminal is reached, or
   * `null` for none.
   */
  #facility;

  /**
   * @type {?boolean} Whether there is a controlling terminal, once asked;
   * `null` before.
   */
  #present = null;

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The object's `iota`.
   * @param {?TerminalFacility} facility How the controlling terminal is
   *   reached, or `null` if the vat has none to reach.
   */
  constructor(iota, facility) {
    super(iota);

    if ((facility !== null)
        && ((typeof facility?.isPresent !== 'function')
          || (typeof facility?.queryBackground !== 'function'))) {
      throw FlanArgError.mustBe('facility', 'TerminalFacility');
    }

    this.#facility = facility;
  }

  //
  // Instance members
  //

  /**
   * @returns {?TerminalFacility} How the controlling terminal is reached
   * (`null` for none): what a terminal object made again in another vat
   * (see the manual's page on `vats`) reaches it through too.
   */
  get facility() {
    return this.#facility;
  }

  /**
   * Applies the model method `get isPresent`: whether there is a controlling
   * terminal, as the host's facility reports (`false` with no facility). The
   * result is found the first time this is read, and is the same for the rest
   * of the vat's life.
   *
   * @returns {FabricBoolean} The result.
   */
  ['_model_get isPresent']() {
    return this.#isPresent() ? FabricBoolean.TRUE : FabricBoolean.FALSE;
  }

  /**
   * Applies the model method `queryBackground`: asks the controlling
   * terminal for its background color. Each call asks anew. With no
   * controlling terminal (see {@link #_model_get isPresent}), the result is
   * `void`, and nothing is asked.
   *
   * @returns {?FabricString} The color, `"#rrggbb"` in lowercase
   *   hexadecimal, or `null` for `void` (no terminal, no answer, or an
   *   answer that is not understood).
   */
  _model_queryBackground() {
    if (!this.#isPresent()) {
      return null;
    }

    const color = /** @type {TerminalFacility} */ (this.#facility)
      .queryBackground();

    return (color === null) ? null : FabricTerminal.#hexOf(color);
  }

  /**
   * Indicates whether there is a controlling terminal, finding out the
   * first time.
   *
   * @returns {boolean} The result.
   */
  #isPresent() {
    if (this.#present === null) {
      this.#present = (this.#facility?.isPresent() === true);
    }

    return this.#present;
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'Terminal';

  /** @type {FabricClass} The class of these objects, `Terminal`. */
  static CLASS = FabricClass.define('Terminal');

  /** @type {string} The name the terminal object is bound under. */
  static NAME = 'terminal';

  /**
   * Gets the string form of a color, `"#rrggbb"`.
   *
   * @param {{ r: number, g: number, b: number }} color The color, as 8-bit
   *   components.
   * @returns {FabricString} The string.
   */
  static #hexOf({ r, g, b }) {
    const hex = (/** @type {number} */ n) => n.toString(16).padStart(2, '0');

    return FabricString.from(`#${hex(r)}${hex(g)}${hex(b)}`);
  }

  static {
    Object.freeze(this);
  }
}
