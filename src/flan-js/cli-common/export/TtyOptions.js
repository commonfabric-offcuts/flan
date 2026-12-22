import {
  BaseFabricValue, FabricBoolean, FabricInt, FabricRecord, FabricSymbol
} from '@this/data-model';
import { FlanArgError, FlanInternalError, FlanRuntimeError } from '@this/error';
import { SystemFlan } from '@this/flan-system';
import { SpanKind } from '@this/output';
import { PrintFormat, PrintStyle } from '@this/std-print';
import {
  AnsiRenderer, DefaultPalette, DepthColor, Palette
} from '@this/std-tty';
import { MessageText } from '@this/text-syntax';

import { ColorMode } from '#x/ColorMode';
import { PaletteOverride } from '#x/PaletteOverride';
import { WriteFormat } from '#x/WriteFormat';

/**
 * The `--tty` option: its record, read, and the decision it leads to given
 * the facts about where the results go, which the CLI gathers (whether that
 * is a terminal, the terminal's column count and background color, and the
 * environment) and this class judges, so that the decision is testable
 * without a terminal.
 *
 * The policy is written in Flan, in the system Flan module `ttyPolicy`
 * (`src/flan-system/ttyPolicy.flan`, run by `@this/flan-system`'s
 * `SystemFlan`): whether the output is treated as a terminal
 * ({@link #isTerminal}), its width ({@link #widthFor}), what
 * `--incremental-writes` comes to ({@link #incrementalWritesFor}), the
 * depth ({@link #depthFor}), and the color mode (whether the terminal's
 * background is needed, and the mode given the answer). Making the palette
 * from those is here, for now.
 *
 * The decision is policy and nothing more: {@link #printOptions} resolves
 * the write format, this record, and the facts into the options record that
 * a data format's `write()` takes (a format, a layout, whether there is a
 * prefix, a width or none, and for color the one whole palette: the
 * overrides laid over the default palette of the mode, and every color
 * resolved to the one color it is at the depth in force). The
 * results are then printed by that record, by the code which prints for
 * `write()`; nothing here renders anything.
 */
export class TtyOptions {
  /**
   * @type {string} The `color` option: {@link TtyOptions.AUTO},
   * {@link TtyOptions.NONE_NAME}, or a depth, one of `DepthColor.DEPTHS`.
   */
  #color;

  /** @type {string} The `colorMode` option: `light`, `dark`, or `auto`. */
  #colorMode;

  /**
   * @type {?number} The `width` option: a number of columns,
   * `AnsiRenderer.UNLIMITED_WIDTH` for `@none`, or `null` for `@auto`.
   */
  #width;

  /** @type {?PaletteOverride} The `paletteOverrides` option, or `null`. */
  #paletteOverrides;

  /**
   * @type {boolean} Whether the output is treated as not a terminal whatever
   * it is, so that nothing about it is detected.
   */
  #notTerminal;

  /**
   * @type {object} These options as the `ttyPolicy` module takes them: its
   * `tty` record, as plain JS (see `JsValueUtil.toFabric()`).
   */
  #policyOptions;

  /**
   * Constructs an instance.
   *
   * @param {object} [parts] The parts, as named by the getters, each
   *   optional: `color` ({@link TtyOptions.AUTO} when absent), `colorMode`
   *   (`auto` when absent), `width` (`null`, detected, when absent),
   *   `paletteOverrides` (`null`, none, when absent), and `notTerminal`
   *   (`false` when absent).
   */
  constructor(parts = {}) {
    const {
      color            = TtyOptions.AUTO,
      colorMode        = ColorMode.AUTO,
      width            = null,
      paletteOverrides = null,
      notTerminal      = false
    } = parts;

    if (!TtyOptions.COLORS.includes(color)) {
      throw FlanArgError.mustBeOneOf('color', TtyOptions.COLORS);
    } else if (!ColorMode.OPTION_VALUES.includes(colorMode)) {
      throw FlanArgError.mustBeOneOf(
        'colorMode', ColorMode.OPTION_VALUES);
    } else if ((width !== null) && (width !== AnsiRenderer.UNLIMITED_WIDTH)
        && !AnsiRenderer.isWidthInRange(width)) {
      throw FlanArgError.mustBeOneOf('width', [
        `integer from ${AnsiRenderer.MIN_WIDTH} through`
        + ` ${AnsiRenderer.MAX_WIDTH}`,
        'Infinity', 'null'
      ]);
    } else if ((paletteOverrides !== null)
        && !(paletteOverrides instanceof PaletteOverride)) {
      throw FlanArgError.mustBeOneOf(
        'paletteOverrides', ['PaletteOverride', 'null']);
    } else if (typeof notTerminal !== 'boolean') {
      throw FlanArgError.mustBe('notTerminal', 'boolean');
    }

    this.#color            = color;
    this.#colorMode        = colorMode;
    this.#width            = width;
    this.#paletteOverrides = paletteOverrides;
    this.#notTerminal      = notTerminal;
    this.#policyOptions    = Object.freeze({
      color:     Symbol.for(color),
      colorMode: Symbol.for(colorMode),
      notTerminal,
      width:     TtyOptions.#policyWidth(width)
    });
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {string} The `color` option: {@link TtyOptions.AUTO},
   * {@link TtyOptions.NONE_NAME}, or a depth.
   */
  get color() {
    return this.#color;
  }

  /** @returns {string} The `colorMode` option: `light`, `dark`, or `auto`. */
  get colorMode() {
    return this.#colorMode;
  }

  /**
   * @returns {boolean} Whether the output is treated as not a terminal
   * whatever it is (see {@link #isTerminal}).
   */
  get notTerminal() {
    return this.#notTerminal;
  }

  /** @returns {?PaletteOverride} The `paletteOverrides` option, or `null`. */
  get paletteOverrides() {
    return this.#paletteOverrides;
  }

  /**
   * @returns {?number} The `width` option: a number of columns,
   * `AnsiRenderer.UNLIMITED_WIDTH` for `@none`, or `null` for `@auto`.
   */
  get width() {
    return this.#width;
  }

  /**
   * Determines whether the output is treated as a terminal: it is when it is
   * one, unless these options say to treat it as not one
   * ({@link #notTerminal}, which `--tty=none` says and no record does).
   * This is the one determination which everything that depends on the
   * output being a terminal goes by: the detection here ({@link #depthFor},
   * {@link #widthFor}, and the color mode), what `--incremental-writes=auto`
   * comes to, and the fresh line before an error message. This is the
   * `ttyPolicy` module's `isTerminal()`.
   *
   * @param {{ isTTY: boolean }} facts Whether the output is a terminal.
   * @returns {boolean} `true` iff it is treated as one.
   */
  isTerminal(facts) {
    return /** @type {boolean} */ (this.#policy('isTerminal', facts));
  }

  /**
   * Decides whether each result's text is written as it is made (else it is
   * made whole, and then written), given the `--incremental-writes` mode
   * and the facts: mode `on` always is; `off` never is; `auto` is exactly
   * when the output is treated as a terminal ({@link #isTerminal}). This is
   * the `ttyPolicy` module's `incrementalWritesOf()`.
   *
   * @param {string} mode The mode: `on`, `off`, or `auto`.
   * @param {{ isTTY: boolean }} facts Whether the output is a terminal.
   * @returns {boolean} `true` iff each result is written as it is made.
   */
  incrementalWritesFor(mode, facts) {
    if (!TtyOptions.INCREMENTAL_WRITES_MODES.includes(mode)) {
      throw FlanArgError.mustBeOneOf(
        'mode', TtyOptions.INCREMENTAL_WRITES_MODES);
    }

    return /** @type {boolean} */ (this.#policy(
      'incrementalWritesOf', facts, { incrementalWrites: Symbol.for(mode) }));
  }

  /**
   * Decides the depth to color at, given the facts, or that the results are
   * not colored. `none` is never color; a depth is always color, at that
   * depth; `auto` is color exactly when the results go to a terminal, `TERM`
   * is not `dumb`, and `NO_COLOR` is unset or empty, at the detected depth:
   * `rgb` when `COLORTERM` is `truecolor` or `24bit`, `xterm256` when `TERM`
   * contains `256color`, and `ansi16` otherwise. This is the `ttyPolicy`
   * module's `depthOf()`.
   *
   * @param {{ isTTY: boolean, env?: object }} facts Whether the results go
   *   to a terminal, and the environment variables (none when absent).
   * @returns {?string} The depth, or `null` for no color.
   */
  depthFor(facts) {
    const depth = TtyOptions.#nameOf(this.#policy('depthOf', facts));

    if (depth === TtyOptions.NONE_NAME) {
      return null;
    } else if (!DepthColor.DEPTHS.includes(depth)) {
      throw FlanInternalError.systemFlan(TtyOptions.#POLICY_MODULE,
        `\`depthOf()\` gave \`${depth}\`.`);
    }

    return depth;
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
    const width = this.#policy('widthOf', facts);

    if (width === Symbol.for(PrintFormat.NO_WIDTH_NAME)) {
      return AnsiRenderer.UNLIMITED_WIDTH;
    } else if (!AnsiRenderer.isWidthInRange(width)) {
      throw FlanInternalError.systemFlan(TtyOptions.#POLICY_MODULE,
        `\`widthOf()\` gave \`${String(width)}\`.`);
    }

    return /** @type {number} */ (width);
  }

  /**
   * Resolves a write format, these options, and the facts about where the
   * results go into the options record which a data format's `write()`
   * takes, by which the results are printed: `format`; `layout` (not for
   * `fvj1`, which has none); `prefixed`, only when the write format has the
   * prefix (the formats without a prefix choice take no `prefixed` at all);
   * `width`, a number of columns or
   * `@none` ({@link #widthFor}); and, when the results are colored
   * ({@link #depthFor}), `palette`, the whole palette: the default palette
   * of the color mode with the overrides for that mode laid over it, each
   * color resolved to the one color it is at the depth. The mode is the
   * `colorMode` option, or for `auto` the judgment of the terminal's
   * background color, which is asked for only then and only when the
   * results go to a terminal and are colored; with no answer the mode is
   * `light`.
   *
   * @param {WriteFormat} writeFormat The write format.
   * @param {{ isTTY: boolean, columns: ?number, env: object,
   *   queryBackground: () => ?{ r: number, g: number, b: number } }} facts
   *   Whether the results go to a terminal; the terminal's column count, if
   *   it reports one; the environment variables; and a function which asks
   *   the terminal for its background color.
   * @returns {FabricRecord} The options record.
   * @throws {FlanRuntimeError} Thrown if the palette names `border` and
   *   the width is no limit, which is so only where the results do not go to
   *   a terminal and no width is given ({@link TtyOptions.fromValue} refuses
   *   an override with `border` beside `width: @none`).
   */
  printOptions(writeFormat, facts) {
    if (!(writeFormat instanceof WriteFormat)) {
      throw FlanArgError.mustBe('writeFormat', 'WriteFormat');
    }

    this.checkStyling(facts);

    const { format, indent, indented, prefixed } = writeFormat;
    const width   = this.widthFor(facts);
    const palette = this.paletteFor(facts);
    /** @type {Array<[string, BaseFabricValue]>} */
    const entries = [
      [PrintFormat.KEY_FORMAT, new FabricSymbol(format)],
      [PrintFormat.KEY_WIDTH, (width === AnsiRenderer.UNLIMITED_WIDTH)
        ? new FabricSymbol(PrintFormat.NO_WIDTH_NAME)
        : FabricInt.from(width)]
    ];

    if (format !== WriteFormat.FVJ1) {
      entries.push([PrintFormat.KEY_LAYOUT, new FabricSymbol(indented
        ? PrintFormat.INDENTED
        : PrintFormat.COMPACT)]);
    }

    if (indent !== null) {
      entries.push([PrintFormat.KEY_INDENT, FabricInt.from(indent)]);
    }

    if (prefixed) {
      entries.push([PrintFormat.KEY_PREFIXED, FabricBoolean.TRUE]);
    }

    if (palette !== null) {
      entries.push([PrintStyle.KEY_PALETTE, palette.toValue()]);
    }

    return new FabricRecord(entries);
  }

  /**
   * Resolves these options and the facts about an output into the palette
   * a value printed there is styled by: when the output is colored
   * ({@link #depthFor}), the whole palette, as {@link #printOptions}
   * describes it, and otherwise none. With the width ({@link #widthFor}),
   * this is what both a tool's own output and the defaults of a program's
   * streams come to. It does not check that a palette naming `border` has a
   * width to draw it at ({@link #checkStyling}): a tool's own output refuses
   * such a palette, and a stream's defaults leave the `border` out.
   *
   * @param {{ isTTY: boolean, env: object,
   *   queryBackground: () => ?{ r: number, g: number, b: number } }} facts
   *   The facts (see {@link #printOptions}).
   * @returns {?Palette} The palette, or `null` for none.
   */
  paletteFor(facts) {
    const depth = this.depthFor(facts);

    return (depth === null) ? null : this.#paletteAtDepth(facts, depth);
  }

  /**
   * Checks that these options and the facts about an output resolve to a
   * styling which can be drawn ({@link #widthFor}, {@link #paletteFor}),
   * without resolving it, and so without asking the terminal anything: a
   * palette which names `border` needs a width of a number of columns. The
   * default palettes name no `border`, so only the overrides can.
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
    if ((this.#paletteOverrides === null)
        || (this.depthFor(facts) === null)
        || (this.widthFor(facts) !== AnsiRenderer.UNLIMITED_WIDTH)) {
      return;
    }

    const border = SpanKind.BORDER.name;

    if (this.#paletteOverrides.hasForMode(ColorMode.LIGHT, border)
        || this.#paletteOverrides.hasForMode(ColorMode.DARK, border)) {
      throw TtyOptions.#borderNeedsWidth(
        'of a number of columns when the output is not a terminal');
    }
  }

  /**
   * Gets the palette the results are colored by: the default palette of the
   * color mode, with the overrides for that mode laid over it, each color
   * of either resolved to the one color it is at the depth.
   *
   * @param {{ isTTY: boolean,
   *   queryBackground: () => ?{ r: number, g: number, b: number } }} facts
   *   The facts (see {@link #printOptions}).
   * @param {string} depth The depth to color at.
   * @returns {Palette} The palette.
   */
  #paletteAtDepth(facts, depth) {
    const mode     = this.#colorModeFor(facts);
    const base     =
      PaletteOverride.paletteOf(DefaultPalette.recordForMode(mode), depth);
    const override = this.#paletteOverrides?.forMode(mode, depth) ?? null;

    return (override === null) ? base : base.withOverrides(override);
  }

  /**
   * Decides the color mode of colored results, given the facts: the
   * `colorMode` option when it names a mode. For `auto`, the terminal is
   * asked for its background color when the `ttyPolicy` module says the
   * answer is needed (`needsBackground()`), and only then, and the module
   * judges the answer (`colorModeOf()`); with no answer the mode is `light`.
   *
   * @param {{ isTTY: boolean, env?: object,
   *   queryBackground: () => ?{ r: number, g: number, b: number } }} facts
   *   The facts (see {@link #printOptions}).
   * @returns {string} The mode, `light` or `dark`.
   */
  #colorModeFor(facts) {
    let background = null;

    if (this.#policy('needsBackground', facts)) {
      const color = facts.queryBackground();

      background = (color === null) ? null : TtyOptions.#hexOf(color);
    }

    const mode =
      TtyOptions.#nameOf(this.#policy('colorModeOf', facts, { background }));

    if (!ColorMode.MODES.includes(mode)) {
      throw FlanInternalError.systemFlan(TtyOptions.#POLICY_MODULE,
        `\`colorModeOf()\` gave \`${mode}\`.`);
    }

    return mode;
  }

  /**
   * Calls a function of the `ttyPolicy` system Flan module with these
   * options and the facts, as it takes them.
   *
   * @param {string} name The function's name.
   * @param {{ isTTY: boolean, columns?: ?number, env?: object }} facts
   *   Whether the output is a terminal, the terminal's column count, if it
   *   reports one, and the environment variables, if known.
   * @param {object} [extra] More to pass, each optional: `incrementalWrites`,
   *   the `--incremental-writes` mode, as a registered symbol, for the
   *   options; and `background`, the terminal's background color as a
   *   string `#rrggbb`, for the facts. `null` (the default for each) leaves
   *   it out.
   * @returns {*} What the function gives, as plain JS.
   */
  #policy(name, facts, extra = {}) {
    const { incrementalWrites = null, background = null } = extra;
    const { columns = null, env = null } = facts;
    const tty = (incrementalWrites === null)
      ? this.#policyOptions
      : { ...this.#policyOptions, incrementalWrites };

    return SystemFlan.call(TtyOptions.#POLICY_MODULE, name, [
      tty,
      {
        background: background ?? undefined,
        columns:    Number.isInteger(columns) ? columns : undefined,
        env:        (env === null) ? undefined : TtyOptions.#policyEnv(env),
        isTerminal: Boolean(facts.isTTY)
      }
    ]);
  }

  //
  // Static members
  //

  /** @type {string} The system Flan module of the tty policy. */
  static #POLICY_MODULE = 'ttyPolicy';

  /**
   * @type {ReadonlyArray<string>} The environment variables the `ttyPolicy`
   * module reads.
   */
  static #POLICY_ENV_NAMES = Object.freeze(['COLORTERM', 'NO_COLOR', 'TERM']);

  /**
   * @type {ReadonlyArray<string>} The modes `--incremental-writes` takes,
   * which {@link #incrementalWritesFor} takes.
   */
  static INCREMENTAL_WRITES_MODES = Object.freeze(['off', 'on', 'auto']);

  /**
   * @type {string} What the options are of, as the errors for an option
   * name it (see `FlanRuntimeError.optionClass()`).
   */
  static SUBJECT = 'tty';

  /** @type {string} Option value: detect it. */
  static AUTO = 'auto';

  /** @type {string} Option value, and the option's own shorthand: none. */
  static NONE_NAME = 'none';

  /**
   * @type {ReadonlyArray<string>} What the `color` option may be: `auto`,
   * `none`, and each depth.
   */
  static COLORS = Object.freeze(
    [TtyOptions.AUTO, TtyOptions.NONE_NAME, ...DepthColor.DEPTHS]);

  /** @type {string} Options key: whether to color, and at what depth. */
  static KEY_COLOR = 'color';

  /** @type {string} Options key: which default palette. */
  static KEY_COLOR_MODE = 'colorMode';

  /** @type {string} Options key: the palette overrides. */
  static KEY_PALETTE_OVERRIDES = 'paletteOverrides';

  /** @type {string} Options key: the output width. */
  static KEY_WIDTH = PrintFormat.KEY_WIDTH;

  /**
   * @type {string} The keys of the `--tty` record, as a tool's `--help` lists
   * them: two lines for each, indented to stand under the description of the
   * option, which begins in column 29. It has no newline at its end.
   */
  static HELP_KEYS = [
    'color: `@auto` (default), `@none`, or a depth',
    '  (`@ansi16`, `@xterm256`, `@rgb`).',
    'colorMode: `@auto` (default), `@light`, or',
    '  `@dark`: which default palette.',
    'paletteOverrides: a palette record, laid',
    '  over the default palette.',
    'width: `@auto` (default: the terminal\'s),',
    `  \`@none\`, or ${AnsiRenderer.MIN_WIDTH} through ${AnsiRenderer.MAX_WIDTH} columns.`
  ].map((line) => `${' '.repeat(30)}${line}`).join('\n');

  /** @type {TtyOptions} The options when `--tty` is not given. */
  static DEFAULT = new TtyOptions();

  /**
   * @type {TtyOptions} What `--tty=none` gives: the output treated as not a
   * terminal, with no color and no layout, and so nothing detected and
   * nothing asked of the terminal.
   */
  static NONE = new TtyOptions({
    color:       TtyOptions.NONE_NAME,
    width:       AnsiRenderer.UNLIMITED_WIDTH,
    notTerminal: true
  });

  /**
   * Makes an instance from the record a `--tty` option gives. Every key is
   * optional: `color` is the symbol `@auto`, `@none`, or a depth (`@ansi16`,
   * `@xterm256`, `@rgb`); `colorMode` is `@auto`, `@light`, or `@dark`;
   * `width` is `@auto`, `@none`, or an `int` in the renderer's range; and
   * `paletteOverrides` is a palette record or a per-mode record (see
   * {@link PaletteOverride}). The keys this record shares with the options
   * of a data format's `write()` (`color`, `width`) are read as those are
   * (`PrintFormat.symbolOption()`, `PrintFormat.widthOption()`), with the
   * detecting value `@auto` besides.
   *
   * @param {BaseFabricValue} value The record.
   * @returns {TtyOptions} The options.
   * @throws {FlanRuntimeError} Thrown if the value is not a record, or
   *   the record has a key which is not an option, an option of the wrong
   *   type, a name which an option does not take, a width out of range,
   *   overrides which are not a palette, or overrides which name `border`
   *   beside `width: @none`.
   */
  static fromValue(value) {
    BaseFabricValue.mustBeValue(value);

    const subject = TtyOptions.SUBJECT;

    if (value.typeName !== 'record') {
      throw new FlanRuntimeError(
        `The ${subject} options must be a \`Record\`; got a value of class`
        + ` \`${MessageText.contentOf(value.className)}\`.`);
    }

    const parts   = {};
    const entries = /** @type {Iterable<[string, *]>} */ (
      /** @type {*} */ (value).entries());

    for (const [key, member] of entries) {
      switch (key) {
        case TtyOptions.KEY_COLOR: {
          const name = PrintFormat.symbolOption(key, member, subject);

          if (!TtyOptions.COLORS.includes(name)) {
            throw FlanRuntimeError.unknownPrintColor(name, subject);
          }

          parts.color = name;
          break;
        }

        case TtyOptions.KEY_COLOR_MODE: {
          const name = PrintFormat.symbolOption(key, member, subject);

          if (!ColorMode.OPTION_VALUES.includes(name)) {
            throw new FlanRuntimeError(
              `Unknown ${subject} color mode: \`${MessageText.contentOf(name)}\`.`);
          }

          parts.colorMode = name;
          break;
        }

        case TtyOptions.KEY_WIDTH: {
          parts.width = TtyOptions.#widthOption(key, member);
          break;
        }

        case TtyOptions.KEY_PALETTE_OVERRIDES: {
          if (member.typeName !== 'record') {
            throw FlanRuntimeError.optionClass(
              key, ['Record'], member.className, subject);
          }

          try {
            parts.paletteOverrides = PaletteOverride.fromValue(member);
          } catch (e) {
            if (e instanceof FlanArgError) {
              throw FlanRuntimeError.optionNotWellFormed(
                key, 'a palette record or a per-mode record', e.message,
                subject);
            }
            throw e;
          }

          break;
        }

        default: {
          // Every key the record has which is not an option.
          const known = [
            TtyOptions.KEY_COLOR, TtyOptions.KEY_COLOR_MODE,
            TtyOptions.KEY_PALETTE_OVERRIDES, TtyOptions.KEY_WIDTH
          ];

          throw FlanRuntimeError.unknownOption(
            BaseFabricValue.keysNotTaken(/** @type {*} */ (value).keys(),
              (k) => known.includes(k)),
            subject);
        }
      }
    }

    // The check is on what the record gives, whichever mode's palette ends
    // up in effect and whether or not the results end up colored.
    if ((parts.width === AnsiRenderer.UNLIMITED_WIDTH)
        && PaletteOverride.MODE_KEYS.some((mode) => {
          return parts.paletteOverrides
            ?.hasForMode(mode, SpanKind.BORDER.name) ?? false;
        })) {
      throw TtyOptions.#borderNeedsWidth('of a number of columns or `@auto`');
    }

    return new TtyOptions(parts);
  }

  /**
   * Makes the error for a palette which names `border` where there is no
   * number of columns to draw it at.
   *
   * @param {string} needed What the `width` must be, as it reads after
   *   "`width`".
   * @returns {FlanRuntimeError} The error.
   */
  static #borderNeedsWidth(needed) {
    return new FlanRuntimeError(
      'Cannot use a `border` palette entry without a'
      + ` ${TtyOptions.SUBJECT} option \`width\` ${needed}.`);
  }

  /**
   * Gets the color written as the `ttyPolicy` module takes a background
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
   * Gets the name of a registered symbol which a `ttyPolicy` function gave.
   *
   * @param {*} value What the function gave.
   * @returns {string} The symbol's name, or a description of what was given
   *   in its place (for the error about it).
   */
  static #nameOf(value) {
    return ((typeof value === 'symbol') && (Symbol.keyFor(value) !== undefined))
      ? /** @type {string} */ (Symbol.keyFor(value))
      : String(value);
  }

  /**
   * Gets the environment variables as the `ttyPolicy` module takes them:
   * the ones it reads (`TERM`, `COLORTERM`, and `NO_COLOR`) which are set.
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

  /**
   * Gets the `width` option as the `ttyPolicy` module takes it.
   *
   * @param {?number} width The option: a number of columns,
   *   `AnsiRenderer.UNLIMITED_WIDTH` for `@none`, or `null` for `@auto`.
   * @returns {number|symbol} The width: the number of columns, or the
   *   registered symbol of `@none` or `@auto`.
   */
  static #policyWidth(width) {
    if (width === null) {
      return Symbol.for(TtyOptions.AUTO);
    } else if (width === AnsiRenderer.UNLIMITED_WIDTH) {
      return Symbol.for(PrintFormat.NO_WIDTH_NAME);
    }

    return width;
  }

  /**
   * Gets what the `width` option gives: `null` for `@auto`, and otherwise
   * what the same option of a data format's `write()` gives
   * (`PrintFormat.widthOption()`), which must be a width a renderer takes.
   *
   * @param {string} key The option's key.
   * @param {*} value The option's value.
   * @returns {?number} The width, or `null` for the detected one.
   */
  static #widthOption(key, value) {
    const subject = TtyOptions.SUBJECT;

    if ((value.typeName === 'symbol') && (value.string === TtyOptions.AUTO)) {
      return null;
    }

    const width = PrintFormat.widthOption(key, value, subject);

    if ((width !== AnsiRenderer.UNLIMITED_WIDTH)
        && !AnsiRenderer.isWidthInRange(width)) {
      throw FlanRuntimeError.optionWrongValue(key,
        `an integer from ${AnsiRenderer.MIN_WIDTH} through`
        + ` ${AnsiRenderer.MAX_WIDTH}, \`@none\`, or \`@auto\``,
        String(width), subject);
    }

    return width;
  }

  static {
    Object.freeze(this);
  }
}
