/**
 * Loads the project's Markdown files for the documentation checks.
 * Node-only.
 */

import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

import { MarkdownDoc } from './MarkdownDoc.js';

/** The project's Markdown files. */
export class DocFiles {
  /**
   * @type {Set<string>} Directory names never descended into: build output,
   * installed packages, and Git's own.
   */
  static #SKIPPED_DIRS = new Set(['.git', 'node_modules', 'out']);

  /**
   * Loads every Markdown file (`*.md`) under the project directory, except
   * under the directories named in {@link DocFiles.#SKIPPED_DIRS}. Paths are
   * relative to the project directory, using `/` as the separator, and the
   * result is sorted by path.
   *
   * @param {string} projectDir The project directory.
   * @returns {Promise<Array<MarkdownDoc>>} The files.
   */
  static async load(projectDir) {
    const paths = [];

    const walk = async (dir) => {
      const entries = await readdir(dir, { withFileTypes: true });

      for (const entry of entries) {
        const full = join(dir, entry.name);

        if (entry.isDirectory()) {
          if (!DocFiles.#SKIPPED_DIRS.has(entry.name)) {
            await walk(full);
          }
        } else if (entry.isFile() && entry.name.endsWith('.md')) {
          paths.push(relative(projectDir, full).split('\\').join('/'));
        }
      }
    };

    await walk(projectDir);
    paths.sort();

    const result = [];

    for (const path of paths) {
      const text = await readFile(join(projectDir, path), 'utf8');
      result.push(new MarkdownDoc(path, text));
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
