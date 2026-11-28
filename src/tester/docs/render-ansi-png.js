/**
 * Renders ANSI-colored text as a PNG image. Usage:
 *
 *     node render-ansi-png.js [<option>...] [<file>]
 *
 * Reads the text from `<file>`, or from stdin when none is given, and writes
 * the image named by `--out=<png>` (required). The text may carry the SGR
 * sequences `fvi` emits at every depth: `0` (reset), `1` (bold), `2` (dim),
 * foreground and background colors as `38;2;R;G;B` and `48;2;R;G;B`, as
 * `38;5;N` and `48;5;N` (the xterm 256-color table), and as `30`-`37`,
 * `90`-`97`, `40`-`47`, and `100`-`107` (the sixteen standard colors, at
 * their xterm values). Other parameters are an error.
 *
 * Options: `--background=<#hex>` is the page background and the color behind
 * unstyled text (default `#ffffff`); `--foreground=<#hex>` is the color of
 * unstyled text (default `#000000`); `--font-size=<px>` (default `14`);
 * `--scale=<n>` is the device scale factor (default `2`). The text is laid out
 * in a `<pre>` (monospace, line height 1.35, one line and two columns of
 * padding) and screenshot by headless Chromium. The same input renders to
 * the same image, as far as Chromium's rasterization is stable.
 */

import { readFileSync } from 'node:fs';
import { argv, exit, stdin } from 'node:process';

import { chromium } from 'playwright';

/** @type {string} The ESC character. */
const ESC = '\x1b';

/**
 * The xterm color table: the 256 indexed colors as `#rrggbb`, laid out as
 * xterm's 256-color extension defines them (its `256colres.pl`): the sixteen
 * system colors, a 6x6x6 cube, and a 24-step gray ramp.
 */
class XtermColors {
  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} The sixteen standard colors: xterm's
   * default `color0` through `color15` (its `XTerm-col.ad`), at the values
   * X11's `rgb.txt` gives those names.
   */
  static #STANDARD = Object.freeze([
    '#000000', '#cd0000', '#00cd00', '#cdcd00',
    '#0000ee', '#cd00cd', '#00cdcd', '#e5e5e5',
    '#7f7f7f', '#ff0000', '#00ff00', '#ffff00',
    '#5c5cff', '#ff00ff', '#00ffff', '#ffffff'
  ]);

  /** @type {ReadonlyArray<number>} The levels of the 6x6x6 cube. */
  static #CUBE_LEVELS = Object.freeze([0, 95, 135, 175, 215, 255]);

  /**
   * Gets an indexed color.
   *
   * @param {number} index The index, `0` through `255`.
   * @returns {string} The color, as `#rrggbb`.
   */
  static at(index) {
    if (!Number.isInteger(index) || (index < 0) || (index > 255)) {
      throw new Error(`Bad color index: ${index}`);
    } else if (index < 16) {
      return XtermColors.#STANDARD[index];
    } else if (index < 232) {
      const i = index - 16;
      const levels = XtermColors.#CUBE_LEVELS;
      return XtermColors.hex(
        levels[Math.floor(i / 36)], levels[Math.floor(i / 6) % 6],
        levels[i % 6]);
    } else {
      const v = 8 + (10 * (index - 232));
      return XtermColors.hex(v, v, v);
    }
  }

  /**
   * Formats components as `#rrggbb`.
   *
   * @param {number} r Red.
   * @param {number} g Green.
   * @param {number} b Blue.
   * @returns {string} The color.
   */
  static hex(r, g, b) {
    return '#' + [r, g, b]
      .map((n) => n.toString(16).padStart(2, '0')).join('');
  }

  static {
    Object.freeze(this);
  }
}

/**
 * The style in force at a point in the text, as the SGR parameters set it.
 */
class SgrState {
  /** @type {boolean} Bold? */
  bold = false;

  /** @type {boolean} Dim? */
  dim = false;

  /** @type {?string} The foreground, as a CSS color, or `null` if unset. */
  color = null;

  /** @type {?string} The background, as a CSS color, or `null` if unset. */
  background = null;

  //
  // Instance members
  //

  /** @returns {boolean} Whether nothing is set. */
  get isEmpty() {
    return !this.bold && !this.dim
      && (this.color === null) && (this.background === null);
  }

  /** @returns {string} The CSS declarations for this state. */
  get css() {
    const parts = [];

    if (this.bold) {
      parts.push('font-weight: bold');
    }
    if (this.dim) {
      parts.push('opacity: 0.6');
    }
    if (this.color !== null) {
      parts.push(`color: ${this.color}`);
    }
    if (this.background !== null) {
      parts.push(`background-color: ${this.background}`);
    }

    return parts.join('; ');
  }

  /**
   * Applies an SGR parameter list.
   *
   * @param {string} params The parameters, `;`-separated.
   */
  apply(params) {
    const nums = (params === '') ? [0] : params.split(';').map(Number);

    for (let i = 0; i < nums.length; i++) {
      const n = nums[i];

      if (n === 0) {
        this.bold       = false;
        this.dim        = false;
        this.color      = null;
        this.background = null;
      } else if (n === 1) {
        this.bold = true;
      } else if (n === 2) {
        this.dim = true;
      } else if ((n === 38) || (n === 48)) {
        const [color, used] = SgrState.#extendedColor(nums, i + 1);
        this.#set(n === 38, color);
        i += used;
      } else if (((n >= 30) && (n <= 37)) || ((n >= 90) && (n <= 97))) {
        this.#set(true, XtermColors.at((n < 90) ? (n - 30) : (n - 90 + 8)));
      } else if (((n >= 40) && (n <= 47)) || ((n >= 100) && (n <= 107))) {
        this.#set(false, XtermColors.at((n < 100) ? (n - 40) : (n - 100 + 8)));
      } else {
        throw new Error(`Unexpected SGR parameter: ${n}`);
      }
    }
  }

  /**
   * Sets the foreground or background.
   *
   * @param {boolean} foreground Foreground (`true`) or background?
   * @param {string} color The color.
   */
  #set(foreground, color) {
    if (foreground) {
      this.color = color;
    } else {
      this.background = color;
    }
  }

  //
  // Static members
  //

  /**
   * Reads the color of an extended (`38`/`48`) parameter.
   *
   * @param {Array<number>} nums All the parameters.
   * @param {number} at Index of the parameter after the `38`/`48`.
   * @returns {[string, number]} The color and how many parameters it used.
   */
  static #extendedColor(nums, at) {
    switch (nums[at]) {
      case 2: {
        const [r, g, b] = nums.slice(at + 1, at + 4);
        return [XtermColors.hex(r, g, b), 4];
      }

      case 5: {
        return [XtermColors.at(nums[at + 1]), 2];
      }

      default: {
        throw new Error(`Unexpected SGR color form: ${nums.join(';')}`);
      }
    }
  }

  static {
    Object.freeze(this);
  }
}

/**
 * Escapes text for HTML.
 *
 * @param {string} text The text.
 * @returns {string} The escaped text.
 */
function escapeHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Converts colored text to the body of a `<pre>`.
 *
 * The scan takes the approach of ANSI-to-HTML converters such as `ansi_up`
 * (Dru Nelson, MIT) and `ansi-to-html` (Rob Burns, MIT): SGR parameters
 * update a running style, and each run of text becomes a `<span>` with
 * inline styles; theirs are stateful streaming parsers, this a one-pass scan.
 *
 * @param {string} text The text, with SGR sequences.
 * @returns {string} The HTML.
 */
function htmlOf(text) {
  const state  = new SgrState();
  const pieces = [];
  const regex  = new RegExp(`${ESC}\\[([0-9;]*)m`, 'g');
  let   at     = 0;

  const emit = (run) => {
    if (run === '') {
      return;
    }
    const escaped = escapeHtml(run);
    pieces.push(state.isEmpty
      ? escaped
      : `<span style="${state.css}">${escaped}</span>`);
  };

  for (;;) {
    const match = regex.exec(text);

    if (match === null) {
      break;
    }

    emit(text.slice(at, match.index));
    state.apply(match[1]);
    at = match.index + match[0].length;
  }

  emit(text.slice(at));

  return pieces.join('');
}

/**
 * The rendering options.
 */
class Options {
  /** @type {string} The output path; empty if not given. */
  out = '';

  /** @type {string} The page background. */
  background = '#ffffff';

  /** @type {string} The color of unstyled text. */
  foreground = '#000000';

  /** @type {number} The font size, in pixels. */
  fontSize = 14;

  /** @type {number} The device scale factor. */
  scale = 2;

  /** @type {?string} The input file, or `null` for stdin. */
  file = null;

  //
  // Static members
  //

  /**
   * Parses the command line.
   *
   * @param {Array<string>} args The arguments.
   * @returns {Options} The options.
   */
  static parse(args) {
    const result = new Options();
    const hex    = /^#[0-9a-fA-F]{6}$/;

    for (const arg of args) {
      const match = /^--([a-z-]+)=(.*)$/s.exec(arg);

      if (match === null) {
        if (arg.startsWith('--') || (result.file !== null)) {
          throw new Error(`Unexpected argument: ${arg}`);
        }
        result.file = arg;
        continue;
      }

      const [, name, value] = match;

      switch (name) {
        case 'out': {
          result.out = value;
          break;
        }

        case 'background':
        case 'foreground': {
          if (!hex.test(value)) {
            throw new Error(`\`--${name}\` must be \`#rrggbb\`; got ${value}`);
          }
          result[name] = value;
          break;
        }

        case 'font-size':
        case 'scale': {
          const n = Number(value);
          if (!(n > 0)) {
            throw new Error(`\`--${name}\` must be positive; got ${value}`);
          }
          result[(name === 'scale') ? 'scale' : 'fontSize'] = n;
          break;
        }

        default: {
          throw new Error(`Unknown option: --${name}`);
        }
      }
    }

    if (result.out === '') {
      throw new Error('Missing `--out=<png>`.');
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}

/**
 * Makes the page.
 *
 * @param {Options} options The options.
 * @param {string} body The `<pre>` body.
 * @returns {string} The page.
 */
function pageOf(options, body) {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  html, body { margin: 0; padding: 0; background: ${options.background}; }
  pre {
    display: inline-block;
    margin: 0;
    padding: 1.35em 2ch;
    background: ${options.background};
    color: ${options.foreground};
    font-family: "SF Mono", Menlo, Consolas, monospace;
    font-size: ${options.fontSize}px;
    line-height: 1.35;
  }
</style>
</head>
<body><pre>${body}</pre></body>
</html>
`;
}

/**
 * Reads all of a file or of stdin.
 *
 * @param {?string} file The file, or `null` for stdin.
 * @returns {Promise<string>} The text.
 */
async function readInput(file) {
  if (file !== null) {
    return readFileSync(file, 'utf-8');
  }

  const chunks = [];

  for await (const chunk of stdin) {
    chunks.push(chunk);
  }

  return Buffer.concat(chunks).toString('utf-8');
}

/**
 * Main.
 *
 * @returns {Promise<number>} The exit code.
 */
async function main() {
  let options;

  try {
    options = Options.parse(argv.slice(2));
  } catch (e) {
    console.error(`${e.message}`);
    console.error(
      'Usage: node render-ansi-png.js --out=<png> [<option>...] [<file>]');
    return 2;
  }

  const text    = await readInput(options.file);
  const browser = await chromium.launch();

  try {
    const page = await browser.newPage({ deviceScaleFactor: options.scale });

    await page.setContent(pageOf(options, htmlOf(text)));
    await page.locator('pre').screenshot({ path: options.out });
    await page.close();
  } finally {
    await browser.close();
  }

  const bytes = readFileSync(options.out).length;
  console.log(`Wrote ${options.out} (${bytes} bytes)`);

  return 0;
}

exit(await main());
