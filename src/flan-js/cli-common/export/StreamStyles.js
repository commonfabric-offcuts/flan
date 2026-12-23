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
 * that stream resolve to ({@link TtyOptions#widthFor},
 * {@link TtyOptions#paletteFor}), as for the tool's own output. Detection
 * goes by each stream's own facts, so one may be a terminal and the other
 * not; an option which decides without detecting decides for both. Each of
 * a stream's two settings is worked out the first time a value printed there
 * leaves it to the stream, so the terminal is asked for its background color
 * only where a palette is to be filled in for styled output, and at most
 * once in all (it is the controlling terminal that is asked, whichever
 * stream it is for).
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
   * @type {Map<number, number>} The widths worked out so far, by descriptor.
   */
  #widths = new Map();

  /**
   * @type {Map<number, ?Palette>} The palettes worked out so far, by
   * descriptor, `null` for a stream which is not colored.
   */
  #palettes = new Map();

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
   * @returns {boolean} Whether working out the palettes of the two streams asks
   * the terminal for its background color.
   */
  get needsBackground() {
    return [...this.#facts.keys()].some(
      (fd) => this.#tty.needsBackground(this.#factsFor(fd)));
  }

  /**
   * Gets the format to print a value to a stream in: the program's, with
   * the stream's settings filled in where the program gave no palette or no
   * width ({@link StreamStyles.filled}).
   *
   * @param {number} fd The stream: `1` for stdout, `2` for stderr.
   * @param {PrintFormat} format The program's format.
   * @returns {PrintFormat} The format to print in.
   */
  formatFor(fd, format) {
    return StreamStyles.filled(
      format, () => this.#widthOf(fd), () => this.#paletteOf(fd));
  }

  /**
   * Gets the facts about a stream, as {@link TtyOptions} takes them.
   *
   * @param {number} fd The stream.
   * @returns {{ isTTY: boolean, columns: ?number, env: object,
   *   queryBackground: () => ?{ r: number, g: number, b: number } }} The
   *   facts.
   */
  #factsFor(fd) {
    const facts = this.#facts.get(fd);

    if (facts === undefined) {
      throw FlanArgError.mustBeOneOf('fd', ['1', '2']);
    }

    return {
      ...facts,
      env:             this.#env,
      queryBackground: this.#queryBackground
    };
  }

  /**
   * Gets a stream's palette, working it out the first time.
   *
   * @param {number} fd The stream.
   * @returns {?Palette} The palette, or `null` for none.
   */
  #paletteOf(fd) {
    let palette = this.#palettes.get(fd);

    if (palette === undefined) {
      palette = this.#tty.paletteFor(this.#factsFor(fd));
      this.#palettes.set(fd, palette);
    }

    return palette;
  }

  /**
   * Gets a stream's width, working it out the first time.
   *
   * @param {number} fd The stream.
   * @returns {number} The width, possibly
   *   {@link PrintFormat.UNLIMITED_WIDTH}.
   */
  #widthOf(fd) {
    let width = this.#widths.get(fd);

    if (width === undefined) {
      width = this.#tty.widthFor(this.#factsFor(fd));
      this.#widths.set(fd, width);
    }

    return width;
  }

  //
  // Static members
  //

  /**
   * Fills in a format where the program gave no palette or no width
   * ({@link PrintFormat#withDefaults}), each of them gotten only then. A
   * palette which names `border` needs a width of a number of columns; where
   * the width comes to no limit (the stream is not a terminal and `--tty`
   * gives no width, or the program gives `width: @none`), the stream's palette
   * is used without its `border` entry, so that nothing about the stream
   * itself is an error.
   *
   * @param {PrintFormat} format The program's format.
   * @param {() => number} getWidth Gets the stream's width, possibly
   *   {@link PrintFormat.UNLIMITED_WIDTH}.
   * @param {() => ?Palette} getPalette Gets the stream's palette, or `null`
   *   for none.
   * @returns {PrintFormat} The format to print in.
   */
  static filled(format, getWidth, getPalette) {
    const unspecified = format.unspecified;

    if (unspecified.length === 0) {
      return format;
    }

    const width   = unspecified.includes(PrintFormat.KEY_WIDTH)
      ? getWidth()
      : format.width;
    const palette = unspecified.includes(PrintStyle.KEY_PALETTE)
      ? getPalette()
      : null;
    let   style   = null;

    if (palette !== null) {
      const border = SpanKind.BORDER.name;
      const drawn  = ((width === PrintFormat.UNLIMITED_WIDTH)
          && palette.has(border))
        ? palette.withOverrides(new Palette([[border, null]]))
        : palette;

      style = new PrintStyle(drawn.toValue());
    }

    return format.withDefaults(style, width);
  }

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
