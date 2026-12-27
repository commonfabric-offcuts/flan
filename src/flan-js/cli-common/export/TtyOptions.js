import {
  BaseFabricValue, FabricBoolean, FabricInt, FabricRecord, FabricSymbol,
  JsValueUtil
} from '@this/data-model';
import { FlanArgError, FlanInternalError, FlanRuntimeError } from '@this/error';
import { SystemFlan } from '@this/flan-system';
import { PrintFormat, PrintStyle } from '@this/std-print';
import { AnsiRenderer, Palette } from '@this/std-tty';

/** @typedef {import('@this/data-model').FabricFunction} FabricFunction */

/**
 * The `--tty` option of `flan`: its record, checked, and the decisions it leads
 * to given the facts about where output goes, which the CLI gathers (whether
 * that is a terminal, the terminal's column count and background color, and
 * the environment), so that a decision is testable without a terminal.
 *
 * All of that is written in Flan, in two system Flan modules, which this class
 * calls through `@this/flan-system`'s `SystemFlan`: `ttyOptions`
 * (`src/flan-system/ttyOptions.flan`), which checks the record
 * ({@link TtyOptions.fromValue}, {@link #checkStyling}) and makes the palette
 * ({@link #paletteFor}); and `ttyPolicy` (`src/flan-system/ttyPolicy.flan`),
 * which decides whether the output is treated as a terminal
 * ({@link #isTerminal}), its width ({@link #widthFor}), and whether the
 * terminal's background color is needed. (`fvi`, which is written in Flan, uses
 * the same two modules.) Nothing here renders anything.
 */
export class TtyOptions {
  /**
   * @type {FabricRecord} The options, as the system Flan modules take them:
   * as `ttyOptions`' `optionsOf()` gives them.
   */
  #options;

  /**
   * Constructs an instance. Use {@link TtyOptions.fromValue}, which checks the
   * options.
   *
   * @param {FabricRecord} options The options, as `ttyOptions`' `optionsOf()`
   *   gives them.
   */
  constructor(options) {
    if (!(options instanceof FabricRecord)) {
      throw FlanArgError.mustBe('options', 'FabricRecord');
    }

    this.#options = options;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Checks that these options and the facts about an output resolve to a
   * styling which can be drawn: a palette which names `border` needs a width
   * of a number of columns. The terminal is asked nothing. This is the
   * `ttyOptions` module's `checkBorder()`.
   *
   * @param {{ isTTY: boolean, columns: ?number, env: object }} facts The
   *   facts (see {@link #printOptions}).
   * @throws {FlanRuntimeError} Thrown if the output is colored, its
   *   width is no limit, and an override names `border`, which is so only
   *   where the output is not a terminal and no width is given
   *   ({@link TtyOptions.fromValue} refuses an override with `border` beside
   *   `width: @none`).
   */
  checkStyling(facts) {
    TtyOptions.#callOptions(
      'checkBorder', [this.#options, TtyOptions.#factsRecord(facts)]);
  }

  /**
   * Determines whether the output is treated as a terminal: it is when it is
   * one, unless these options say to treat it as not one (which `--tty=none`
   * says and no record does). This is the one determination which everything
   * that depends on the output being a terminal goes by: the width, the
   * color, and the line which an error message starts on. This is the
   * `ttyPolicy` module's `isTerminal()`.
   *
   * @param {{ isTTY: boolean }} facts Whether the output is a terminal.
   * @returns {boolean} `true` iff it is treated as one.
   */
  isTerminal(facts) {
    return TtyOptions.#callPolicy('isTerminal', this.#options, facts);
  }

  /**
   * Determines whether {@link #paletteFor} asks the terminal for its background
   * color. This is the `ttyPolicy` module's `needsBackground()`.
   *
   * @param {{ isTTY: boolean, env: object }} facts The facts (see
   *   {@link #printOptions}).
   * @returns {boolean} `true` iff it does.
   */
  needsBackground(facts) {
    return TtyOptions.#callPolicy('needsBackground', this.#options, facts);
  }

  /**
   * Resolves these options and the facts about an output into the palette
   * a value printed there is styled by: when the output is colored, the
   * whole palette, as {@link #printOptions} describes it, and otherwise none.
   * With the width ({@link #widthFor}), this is what both a tool's own output
   * and the defaults of a program's streams come to. It does not check that a
   * palette naming `border` has a width to draw it at ({@link #checkStyling}):
   * such a palette is an error for a tool's own output, and a stream's defaults
   * leave the `border` out. This is the `ttyOptions` module's `paletteOf()`.
   *
   * @param {{ isTTY: boolean, env: object,
   *   queryBackground: () => ?{ r: number, g: number, b: number } }} facts
   *   The facts (see {@link #printOptions}).
   * @returns {?Palette} The palette, or `null` for none.
   */
  paletteFor(facts) {
    // Most output is not colored, and so does not need the `ttyOptions` module
    // loaded, which takes time.
    if (TtyOptions.#callPolicy('depthOf', this.#options, facts)
        === Symbol.for(TtyOptions.NONE_NAME)) {
      return null;
    }

    const color   = this.needsBackground(facts)
      ? facts.queryBackground()
      : null;
    const palette = TtyOptions.#callOptions('paletteOf', [
      this.#options,
      TtyOptions.#factsRecord(
        facts, (color === null) ? null : TtyOptions.#hexOf(color))
    ]);

    return (palette === null) ? null : Palette.fromValue(palette);
  }

  /**
   * Resolves these options and the facts about where a tool's own output goes
   * into the options record by which it prints a value there, in FVAL1 in its
   * default layout: `format`; `width`, a number of columns or `@none`
   * ({@link #widthFor}); and, when the output is colored, `palette`, the whole
   * palette ({@link #paletteFor}): the default palette of the color mode with
   * the overrides for that mode laid over it, each color resolved to the one
   * color it is at the depth. The mode is the `colorMode` option, or for
   * `auto` the judgment of the terminal's background color, which is asked
   * for only then and only when the output is a terminal and is colored; with
   * no answer the mode is `light`.
   *
   * @param {{ isTTY: boolean, columns: ?number, env: object,
   *   queryBackground: () => ?{ r: number, g: number, b: number } }} facts
   *   Whether the output is a terminal; the terminal's column count, if it
   *   reports one; the environment variables; and a function which asks the
   *   terminal for its background color.
   * @returns {FabricRecord} The options record.
   * @throws {FlanRuntimeError} Thrown if the palette names `border` and
   *   the width is no limit, which is so only where the output is not a
   *   terminal and no width is given ({@link TtyOptions.fromValue} refuses an
   *   override with `border` beside `width: @none`).
   */
  printOptions(facts) {
    this.checkStyling(facts);

    const width   = this.widthFor(facts);
    const palette = this.paletteFor(facts);

    /** @type {Array<[string, BaseFabricValue]>} */
    const entries = [
      [PrintFormat.KEY_FORMAT, new FabricSymbol(PrintFormat.FVAL1)],
      [PrintFormat.KEY_WIDTH, (width === AnsiRenderer.UNLIMITED_WIDTH)
        ? new FabricSymbol(PrintFormat.NO_WIDTH_NAME)
        : FabricInt.from(width)]
    ];

    if (palette !== null) {
      entries.push([PrintStyle.KEY_PALETTE, palette.toValue()]);
    }

    return new FabricRecord(entries);
  }

  /**
   * Decides the output width, given the facts: the `width` option when it
   * gives one (a number of columns, or no limit). Otherwise, for a terminal,
   * the terminal's column count when it reports a positive one, clamped to
   * `AnsiRenderer.MIN_WIDTH` through `AnsiRenderer.MAX_WIDTH`, else
   * `AnsiRenderer.DEFAULT_WIDTH`. Otherwise, no limit. Color has no part in
   * it. This is the `ttyPolicy` module's `widthOf()`.
   *
   * @param {{ isTTY: boolean, columns: ?number }} facts Whether the results
   *   go to a terminal, and the terminal's column count, if it reports one.
   * @returns {number} The width, possibly `AnsiRenderer.UNLIMITED_WIDTH`.
   */
  widthFor(facts) {
    const width = TtyOptions.#callPolicy('widthOf', this.#options, facts);

    if (width === Symbol.for(PrintFormat.NO_WIDTH_NAME)) {
      return AnsiRenderer.UNLIMITED_WIDTH;
    } else if (!AnsiRenderer.isWidthInRange(width)) {
      throw FlanInternalError.systemFlan(TtyOptions.#POLICY_MODULE,
        `\`widthOf()\` gave \`${String(width)}\`.`);
    }

    return width;
  }

  //
  // Static members
  //

  /** @type {string} The system Flan module of the option's record. */
  static #OPTIONS_MODULE = 'ttyOptions';

  /** @type {string} The system Flan module of the tty policy. */
  static #POLICY_MODULE = 'ttyPolicy';

  /**
   * @type {string} The tag of the problem with which `ttyOptions` says what
   * is wrong with the options.
   */
  static #BAD_OPTIONS_TAG = 'sys.problem.BadTtyOptions@1';

  /**
   * @type {ReadonlyArray<string>} The environment variables the `ttyPolicy`
   * module reads.
   */
  static #POLICY_ENV_NAMES = Object.freeze(['COLORTERM', 'NO_COLOR', 'TERM']);

  /**
   * @type {string} The option's own shorthand for no terminal, and the name of
   * the depth of output which is not colored.
   */
  static NONE_NAME = 'none';

  /** @type {TtyOptions} The options when `--tty` is not given. */
  static DEFAULT = new TtyOptions(new FabricRecord([]));

  /**
   * @type {TtyOptions} What `--tty=none` gives: the output treated as not a
   * terminal, with no color and no layout, and so nothing detected and
   * nothing asked of the terminal.
   */
  static NONE = new TtyOptions(new FabricRecord([
    ['color', new FabricSymbol('none')],
    ['notTerminal', FabricBoolean.TRUE],
    ['width', new FabricSymbol('none')]
  ]));

  /**
   * @returns {string} The keys of the `--tty` record, as a tool's `--help`
   * lists them: the `ttyOptions` module's `HELP_KEYS`. It has no newline at its
   * end.
   */
  static get HELP_KEYS() {
    const keys = /** @type {*} */ (
      SystemFlan.module(TtyOptions.#OPTIONS_MODULE).getElseNull('HELP_KEYS'));

    return keys.value;
  }

  /**
   * Makes an instance from the record a `--tty` option gives, checked by the
   * `ttyOptions` module's `optionsOf()`.
   *
   * @param {BaseFabricValue} value The record.
   * @returns {TtyOptions} The options.
   * @throws {FlanRuntimeError} Thrown if the value is not a record of the
   *   options, saying what is wrong with it.
   */
  static fromValue(value) {
    BaseFabricValue.mustBeValue(value);

    return new TtyOptions(TtyOptions.#callOptions('optionsOf', [value]));
  }

  /**
   * Calls a function of the `ttyOptions` module.
   *
   * @param {string} name The function's name.
   * @param {Array<BaseFabricValue>} args The arguments.
   * @returns {*} What the function gives, or `null` for `void`.
   * @throws {FlanRuntimeError} Thrown if the function finds something wrong
   *   with the options, with the message about it.
   */
  static #callOptions(name, args) {
    const func = /** @type {FabricFunction} */ (
      SystemFlan.module(TtyOptions.#OPTIONS_MODULE).getElseNull(name));

    try {
      return func.call(args);
    } catch (e) {
      const problem = (e instanceof FlanRuntimeError)
        ? (e.value?.problem ?? null)
        : null;

      if (problem?.tag.string === TtyOptions.#BAD_OPTIONS_TAG) {
        throw new FlanRuntimeError(problem.payload.getElseNull('why').text);
      }

      throw FlanInternalError.systemFlan(TtyOptions.#OPTIONS_MODULE,
        `\`${name}()\` failed: ${/** @type {Error} */ (e).message}`, e);
    }
  }

  /**
   * Calls a function of the `ttyPolicy` module.
   *
   * @param {string} name The function's name.
   * @param {FabricRecord} options The options.
   * @param {{ isTTY: boolean, columns?: ?number, env?: object }} facts The
   *   facts.
   * @returns {*} What the function gives, as plain JS.
   */
  static #callPolicy(name, options, facts) {
    return SystemFlan.call(TtyOptions.#POLICY_MODULE, name,
      [options, TtyOptions.#factsRecord(facts)]);
  }

  /**
   * Gets the facts about an output as the system Flan modules take them.
   *
   * @param {{ isTTY: boolean, columns?: ?number, env?: object }} facts
   *   Whether the output is a terminal, the terminal's column count, if it
   *   reports one, and the environment variables, if known.
   * @param {?string} [background] The terminal's background color, as a
   *   string `#rrggbb`, or `null` (the default) if it is not known.
   * @returns {BaseFabricValue} The facts, a record.
   */
  static #factsRecord(facts, background = null) {
    const { columns = null, env = null } = facts;

    return JsValueUtil.toFabric({
      background: background ?? undefined,
      columns:    Number.isInteger(columns) ? columns : undefined,
      env:        (env === null) ? undefined : TtyOptions.#policyEnv(env),
      isTerminal: Boolean(facts.isTTY)
    });
  }

  /**
   * Gets a color written as the system Flan modules take a background
   * color: a string `#rrggbb`.
   *
   * @param {{ r: number, g: number, b: number }} color The color, each
   *   component 0 through 255.
   * @returns {string} The color as a string.
   */
  static #hexOf({ r, g, b }) {
    const hex = (n) => n.toString(16).padStart(2, '0');

    return `#${hex(r)}${hex(g)}${hex(b)}`;
  }

  /**
   * Gets the environment variables which the `ttyPolicy` module reads,
   * so that no others are converted: `TERM`, `COLORTERM`, and `NO_COLOR`,
   * those which are set.
   *
   * @param {object} env The environment variables.
   * @returns {object} Those of them which the module reads.
   */
  static #policyEnv(env) {
    const result = {};

    for (const name of TtyOptions.#POLICY_ENV_NAMES) {
      const value = env[name];

      if (typeof value === 'string') {
        result[name] = value;
      }
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
