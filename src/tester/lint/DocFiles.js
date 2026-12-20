import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

import { MarkdownDoc } from './MarkdownDoc.js';

/**
 * The project's documentation files, loaded or found for the documentation
 * checks: its Markdown files, and the example files the manual ships beside
 * them. Node-only.
 */
export class DocFiles {
  //
  // Static members
  //

  /**
   * @type {Set<string>} Directory names never descended into: build output,
   * installed packages, and Git's own.
   */
  static #SKIPPED_DIRS = new Set(['.git', 'node_modules', 'out']);

  /**
   * @type {Set<string>} Directories never descended into, by path relative to
   * the project directory: copies of another project's files, which are kept as
   * they are there, and so are not this project's to check.
   */
  static #SKIPPED_PATHS = new Set(['archive/labs']);

  /**
   * @type {Array<string>} The suffixes of the example files under `docs/`:
   * FVAL1 values (`.fval`) and Flan programs (`.flan`).
   */
  static #EXAMPLE_SUFFIXES = ['.fval', '.flan'];

  /**
   * Finds the example files under the project's `docs/`: each file whose
   * name ends in one of {@link DocFiles.#EXAMPLE_SUFFIXES}, outside the
   * Markdown files' fenced blocks, which are the command examples' concern.
   * Paths are as for {@link DocFiles.load}.
   *
   * @param {string} projectDir The project directory.
   * @returns {Promise<Array<string>>} The files' paths.
   */
  static async examplePaths(projectDir) {
    return DocFiles.#pathsUnder(projectDir, join(projectDir, 'docs'),
      (name) => DocFiles.#EXAMPLE_SUFFIXES.some((s) => name.endsWith(s)));
  }

  /**
   * Loads every Markdown file (`*.md`) under the project directory, except
   * under the directories in {@link DocFiles.#SKIPPED_DIRS} and
   * {@link DocFiles.#SKIPPED_PATHS}. Paths are relative to the project
   * directory, using `/` as the separator, and the result is sorted by path.
   *
   * @param {string} projectDir The project directory.
   * @returns {Promise<Array<MarkdownDoc>>} The files.
   */
  static async load(projectDir) {
    const paths = await DocFiles.#pathsUnder(projectDir, projectDir,
      (name) => name.endsWith('.md'));

    const result = [];

    for (const path of paths) {
      const text = await readFile(join(projectDir, path), 'utf8');
      result.push(new MarkdownDoc(path, text));
    }

    return result;
  }

  /**
   * Finds the files under a directory whose names pass a test, except under
   * the directories in {@link DocFiles.#SKIPPED_DIRS} and
   * {@link DocFiles.#SKIPPED_PATHS}.
   *
   * @param {string} projectDir The project directory, which the paths are
   *   relative to, using `/` as the separator.
   * @param {string} dir The directory to search.
   * @param {(name: string) => boolean} test The test of a file's name.
   * @returns {Promise<Array<string>>} The files' paths, sorted.
   */
  static async #pathsUnder(projectDir, dir, test) {
    const paths  = [];
    const pathOf = (full) => relative(projectDir, full).split('\\').join('/');

    const walk = async (current) => {
      const entries = await readdir(current, { withFileTypes: true });

      for (const entry of entries) {
        const full = join(current, entry.name);

        if (entry.isDirectory()) {
          if (!(DocFiles.#SKIPPED_DIRS.has(entry.name)
              || DocFiles.#SKIPPED_PATHS.has(pathOf(full)))) {
            await walk(full);
          }
        } else if (entry.isFile() && test(entry.name)) {
          paths.push(pathOf(full));
        }
      }
    };

    await walk(dir);
    paths.sort();

    return paths;
  }

  static {
    Object.freeze(this);
  }
}
