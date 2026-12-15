import { FlanArgError } from '@this/error';
import { SpanKind } from '@this/output';
import { PrintFormat, PrintStyle } from '@this/std-print';
import { Palette } from '@this/std-tty';

import { TtyOptions } from '#x/TtyOptions';

/**
 * @typedef {{ isTTY: boolean, columns: ?number }} StreamFacts What a tool
 * knows of where one of its streams goes: whether it is a terminal, and the
 * terminal's column count, if it reports one.
 */

/**
 * The settings a command-line tool prints a program's `stdout` and `stderr`
 * with, where the program does not give them itself: for each stream, the
 * width and the palette which the tool's `--tty` options and the facts about
 * that stream resolve to ({@link TtyOptions#stylingFor}), as for the tool's
 * own output. Detection goes by each stream's own facts, so one may be a
 * terminal and the other not; an option which decides without detecting
 * decides for both. A stream's settings are worked out the first time
 * something is printed to it, so the terminal is asked for its background
 * color only where styled output needs it, and at most once in all
 * (it is the controlling terminal that is asked, whichever stream it is for).
 */
export class StreamStyles {
  /** @type {TtyOptions} The `--tty` options. */
  #tty;

  /** @type {object} The environment variables. */
  #env;

  /** @type {Map<number, StreamFacts>} The facts, by descriptor. */
  #facts;

  /**
   * @type {() => ?{ r: number, g: number, b: number }} Asks the terminal for
   * its background color, once: later calls give the first answer.
   */
  #queryBackground;

  /**
   * @type {Map<number, { palette: ?Palette, width: number }>} The settings
   * worked out so far, by descriptor.
   */
  #settings = new Map();

  /**
   * Constructs an instance.
   *
   * @param {TtyOptions} tty The `--tty` options.
   * @param {{ env: object, stdout: StreamFacts, stderr: StreamFacts,
   *   queryBackground: () => ?{ r: number, g: number, b: number } }} facts
   *   The environment variables; the facts about stdout and stderr; and a
   *   function which asks the terminal for its background color, which
   *   should answer the same as any other this tool asks with (see
   *   {@link StreamStyles.onceOnly}).
   */
  constructor(tty, facts) {
    if (!(tty instanceof TtyOptions)) {
      throw FlanArgError.mustBe('tty', 'TtyOptions');
    }

    const { env, stdout, stderr, queryBackground } = facts;

    this.#tty             = tty;
    this.#env             = env ?? {};
    this.#queryBackground = queryBackground;
    this.#facts           = new Map([
      [1, StreamStyles.#factsOf(stdout)],
      [2, StreamStyles.#factsOf(stderr)]
    ]);

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Gets the format to print a value to a stream in: the program's, with
   * the stream's settings filled in where the program gave no palette or no
   * width ({@link PrintFormat#withDefaults}). A palette which names `border`
   * needs a width of a number of columns; where the width comes to no limit
   * (the stream is not a terminal and `--tty` gives no width, or the
   * program gives `width: @none`), the stream's palette is used without its
   * `border` entry, so that nothing about the stream itself is an error.
   *
   * @param {number} fd The stream: `1` for stdout, `2` for stderr.
   * @param {PrintFormat} format The program's format.
   * @returns {PrintFormat} The format to print in.
   */
  formatFor(fd, format) {
    const unspecified = format.unspecified;

    if (unspecified.length === 0) {
      return format;
    }

    const { palette, width } = this.#settingsOf(fd);
    const finalWidth = unspecified.includes(PrintFormat.KEY_WIDTH)
      ? width
      : format.width;
    let   style      = null;

    if (palette !== null) {
      const border = SpanKind.BORDER.name;
      const drawn  = ((finalWidth === PrintFormat.UNLIMITED_WIDTH)
          && palette.has(border))
        ? palette.withOverrides(new Palette([[border, null]]))
        : palette;

      style = new PrintStyle(drawn.toValue());
    }

    return format.withDefaults(style, width);
  }

  /**
   * Gets a stream's settings, working them out the first time.
   *
   * @param {number} fd The stream.
   * @returns {{ palette: ?Palette, width: number }} The settings.
   */
  #settingsOf(fd) {
    let settings = this.#settings.get(fd);

    if (settings === undefined) {
      const facts = this.#facts.get(fd);

      if (facts === undefined) {
        throw FlanArgError.mustBeOneOf('fd', ['1', '2']);
      }

      settings = this.#tty.stylingFor({
        ...facts,
        env:             this.#env,
        queryBackground: this.#queryBackground
      });
      this.#settings.set(fd, settings);
    }

    return settings;
  }

  //
  // Static members
  //

  /**
   * Makes the settings for a tool's run: what `--tty` and the facts the I/O
   * environment gives about each stream resolve to.
   *
   * @param {TtyOptions} tty The tty options.
   * @param {object} io The I/O environment: its environment variables, and
   *   the facts about stdout (`isTTY`, `columns`) and stderr
   *   (`stderrIsTTY`, `stderrColumns`).
   * @param {() => ?{ r: number, g: number, b: number }} queryBackground
   *   Asks the terminal for its background color, at most once
   *   ({@link StreamStyles.backgroundQueryOf}).
   * @returns {StreamStyles} The settings.
   */
  static forIo(tty, io, queryBackground) {
    return new StreamStyles(tty, {
      env:    io.env ?? {},
      stdout: { isTTY: Boolean(io.isTTY), columns: io.columns ?? null },
      stderr: {
        isTTY:   Boolean(io.stderrIsTTY),
        columns: io.stderrColumns ?? null
      },
      queryBackground
    });
  }

  /**
   * Gets the function by which everything in a tool's run that needs the
   * terminal's background color asks for it: the I/O environment's
   * `queryBackground()` (if it has one), asked at most once
   * ({@link StreamStyles.onceOnly}).
   *
   * @param {object} io The I/O environment.
   * @returns {() => ?{ r: number, g: number, b: number }} The function.
   */
  static backgroundQueryOf(io) {
    return StreamStyles.onceOnly(() => io.queryBackground?.() ?? null);
  }

  /**
   * Wraps a function which asks the terminal for its background color so
   * that it asks at most once: every call after the first gives the first
   * call's answer. A tool hands the same wrapped function to everything that
   * might ask.
   *
   * @param {() => ?{ r: number, g: number, b: number }} query The function.
   * @returns {() => ?{ r: number, g: number, b: number }} The wrapped one.
   */
  static onceOnly(query) {
    let asked  = false;
    let answer = null;

    return () => {
      if (!asked) {
        asked  = true;
        answer = query() ?? null;
      }

      return answer;
    };
  }

  /**
   * Gets a stream's facts in the form this class keeps them.
   *
   * @param {?StreamFacts} facts The facts, or nothing known.
   * @returns {StreamFacts} The facts.
   */
  static #factsOf(facts) {
    const isTTY = Boolean(facts?.isTTY);

    return Object.freeze({
      isTTY,
      columns: isTTY ? (facts?.columns ?? null) : null
    });
  }

  static {
    Object.freeze(this);
  }
}
