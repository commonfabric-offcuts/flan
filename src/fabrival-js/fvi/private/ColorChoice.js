import { AnsiRenderer, FabrivalArgumentError } from '@this/fabrival';

/**
 * The `--tty-color` option: its parsing, and the decision it leads to given the
 * facts about the output, which the CLI gathers (whether the output is a
 * terminal, and the environment) and this class judges, so that the
 * decision is testable without a terminal.
 */
export class ColorChoice {
  /** @type {string} The mode, one of {@link ColorChoice.MODES}. */
  #mode;

  /**
   * @type {?string} The depth given, one of `AnsiRenderer.DEPTHS`, or `null`
   * for the detected one.
   */
  #depth;

  /**
   * Constructs an instance.
   *
   * @param {string} mode The mode, one of {@link ColorChoice.MODES}.
   * @param {?string} [depth] The depth, one of `AnsiRenderer.DEPTHS`, or
   *   `null` (the default) for the detected one.
   */
  constructor(mode, depth = null) {
    if (!ColorChoice.MODES.includes(mode)) {
      throw FabrivalArgumentError.mustBeOneOf('mode', ColorChoice.MODES);
    } else if ((depth !== null) && !AnsiRenderer.DEPTHS.includes(depth)) {
      throw FabrivalArgumentError.unknownColorDepth(depth);
    } else if ((mode === ColorChoice.OFF) && (depth !== null)) {
      throw FabrivalArgumentError.mustBe('depth', 'null, for mode `off`');
    }

    this.#mode  = mode;
    this.#depth = depth;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {?string} The depth given, or `null` for the detected one. */
  get depth() {
    return this.#depth;
  }

  /** @returns {string} The mode. */
  get mode() {
    return this.#mode;
  }

  /**
   * Decides the depth to color at, given the facts, or that output is not
   * to be colored. Mode `off` is never color; `on` always is; `auto` is
   * color exactly when the output is a terminal, `TERM` is not `dumb`, and
   * `NO_COLOR` is unset or empty. The depth is the one given to this
   * instance, or else the detected one: `rgb` when `COLORTERM` is
   * `truecolor` or `24bit`, `xterm256` when `TERM` contains `256color`, and
   * `ansi16` otherwise.
   *
   * @param {{ isTTY: boolean, env: object }} facts Whether the output is a
   *   terminal, and the environment variables.
   * @returns {?string} The depth to color at, or `null` for no color.
   */
  resolve(facts) {
    const { isTTY, env } = facts;
    const term  = env.TERM ?? '';

    switch (this.#mode) {
      case ColorChoice.OFF: {
        return null;
      }

      case ColorChoice.AUTO: {
        const noColor = env.NO_COLOR ?? '';
        if (!isTTY || (term === 'dumb') || (noColor !== '')) {
          return null;
        }
        break;
      }
    }

    if (this.#depth !== null) {
      return this.#depth;
    }

    const colorTerm = env.COLORTERM ?? '';

    if ((colorTerm === 'truecolor') || (colorTerm === '24bit')) {
      return AnsiRenderer.DEPTH_RGB;
    } else if (term.includes('256color')) {
      return AnsiRenderer.DEPTH_XTERM256;
    }

    return AnsiRenderer.DEPTH_ANSI16;
  }

  //
  // Static members
  //

  /** @type {string} Mode: never color. */
  static OFF = 'off';

  /** @type {string} Mode: always color. */
  static ON = 'on';

  /** @type {string} Mode: color when the output looks like a color terminal. */
  static AUTO = 'auto';

  /** @type {ReadonlyArray<string>} All the modes. */
  static MODES =
    Object.freeze([ColorChoice.OFF, ColorChoice.ON, ColorChoice.AUTO]);

  /** @type {ColorChoice} The default, `auto` at the detected depth. */
  static DEFAULT = new ColorChoice(ColorChoice.AUTO);

  /**
   * Parses the value of a `--tty-color` option: `off`, `on`, `auto`,
   * `on:<depth>`, or `auto:<depth>`.
   *
   * @param {string} text The option value.
   * @returns {?ColorChoice} The choice, or `null` if the text is not one.
   */
  static parse(text) {
    const match = /^(off|on|auto)(?::(ansi16|xterm256|rgb))?$/.exec(text);

    if (!match) {
      return null;
    }

    const [, mode, depth] = match;

    if ((mode === ColorChoice.OFF) && (depth !== undefined)) {
      return null;
    }

    return new ColorChoice(mode, depth ?? null);
  }

  static {
    Object.freeze(this);
  }
}
