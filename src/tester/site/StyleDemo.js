import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { execPath } from 'node:process';

import { DocNode } from './DocNode.js';

/**
 * @typedef {{ mode: string, caption: string, background: string,
 *   foreground: string }} TypeDemoMode A default palette a demo is shown in:
 *   its color mode; the caption of the demo in it; and the background, and the
 *   color of unstyled text, of a terminal which suits it.
 */

/**
 * The style demos of the manual, as the site shows them: each a value which a
 * page links to, in each default palette, as `fvi` writes it, colored and laid
 * out. Node-only: it runs the built `fvi`, `out/flan-js/bin/fvi.js`.
 *
 * A page shows a demo where it has a paragraph which is nothing but a link to a
 * file beside it in `docs/`, a value (`.fval`) or a program (`.flan`). A value
 * is written as FVAL1, with its prefix, so that the style of the prefix shows;
 * a program is run with no input, and its value written in `debug` form, which
 * writes any value. Each is written at the depth `rgb` and the width 80, with
 * the palette's `default` given the background of a terminal which suits the
 * palette, as a terminal would have it.
 */
export class StyleDemo {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {ReadonlyArray<TypeDemoMode>} The modes, in the order shown. */
  static #MODES = Object.freeze([
    {
      mode: 'light', caption: 'The default light palette.',
      background: '#f4f4f4', foreground: '#000000'
    },
    {
      mode: 'dark', caption: 'The default dark palette.',
      background: '#1e1e1e', foreground: '#e5e5e5'
    }
  ]);

  /** @type {RegExp} Matcher for the path of a file which may be a demo. */
  static #PATH_REGEX = /^docs\/(?!development\/).*\.(?:fval|flan)$/;

  /**
   * Gets the path of the demo which a block shows, if it shows one: a
   * paragraph which is nothing but a link to a value's or a program's file in
   * the manual.
   *
   * @param {DocNode} block The block.
   * @returns {?string} The demo's path, relative to the project directory, or
   *   `null` if it is not a demo.
   */
  static pathOf(block) {
    const [link, ...rest] = block.children;

    if ((block.type !== 'paragraph') || (rest.length !== 0)
        || (link?.type !== 'link') || !link.has('path')
        || (link.get('anchor') !== null)) {
      return null;
    }

    const path = link.get('path');

    return StyleDemo.#PATH_REGEX.test(path) ? path : null;
  }

  /**
   * Makes the blocks which show a demo: one for each default palette.
   *
   * @param {string} projectDir The project directory.
   * @param {string} path The path of the demo's file, relative to it.
   * @returns {Array<DocNode>} The blocks.
   * @throws {Error} Thrown if `fvi` does not take the file.
   */
  static blocksOf(projectDir, path) {
    return StyleDemo.#MODES.map(({ mode, caption, background, foreground }) =>
      new DocNode('styledText', {
        text: StyleDemo.#textOf(projectDir, path, mode, background),
        background, foreground, caption
      }));
  }

  /**
   * Runs `fvi` on a demo, in one default palette.
   *
   * @param {string} projectDir The project directory.
   * @param {string} path The path of the demo's file.
   * @param {string} mode The color mode.
   * @param {string} background The background of the palette's `default`.
   * @returns {string} What `fvi` writes, with no newline at its end.
   * @throws {Error} Thrown if `fvi` does not take the file.
   */
  static #textOf(projectDir, path, mode, background) {
    const file   = join(projectDir, path);
    const tty    = `{ color: @rgb, colorMode: @${mode}, width: 80, `
      + `paletteOverrides: { default: { background: "${background}" } } }`;
    const args   = path.endsWith('.flan')
      ? ['--no-read', `--load-from=${file}`, '--write-format=debug']
      : [`--read-from=${file}`, '--write-format=prefixed'];
    const result = spawnSync(execPath,
      [join(projectDir, 'out/flan-js/bin/fvi.js'), ...args, `--tty=${tty}`],
      { encoding: 'utf-8', env: {} });

    if (result.status !== 0) {
      throw new Error(`${path}: The style demo, which \`fvi\` does not take: ${(result.stderr || String(result.error)).trim()}`);
    }

    return result.stdout.replace(/\n$/, '');
  }

  static {
    Object.freeze(this);
  }
}
