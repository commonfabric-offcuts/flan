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
 * the same image, as far as Chromium's rasterization is stable. The HTML of
 * the text is `AnsiText`'s, as the site's is.
 */

import { readFileSync } from 'node:fs';
import { argv, exit, stdin } from 'node:process';

import { AnsiText } from '../site/AnsiText.js';
import { chromium } from 'playwright';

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

    await page.setContent(pageOf(options, AnsiText.htmlOf(text)));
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
