import {
  mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync
} from 'node:fs';
import { dirname, join, relative } from 'node:path';

/**
 * The files of a directory which is generated as a whole, compared with the
 * ones it should have. Node-only.
 */
export class ReferenceFiles {
  /** @type {string} The project directory. */
  #projectDir;

  /** @type {string} The directory, relative to the project's. */
  #dir;

  /**
   * @type {Map<string, string>} The text of each file the directory should
   * have, by its path relative to the project directory.
   */
  #texts;

  /**
   * Constructs an instance.
   *
   * @param {string} projectDir The project directory.
   * @param {string} dir The directory, relative to the project's.
   * @param {Map<string, string>} texts The text of each file it should have,
   *   by its path relative to the project directory.
   */
  constructor(projectDir, dir, texts) {
    this.#projectDir = projectDir;
    this.#dir        = dir;
    this.#texts      = new Map(texts);
    Object.freeze(this);
  }

  /**
   * Finds what is wrong with the directory.
   *
   * @returns {Array<{ path: string, problem: string }>} Each file which is
   *   `missing`, `out of date`, or `left over` (one there should not be), in
   *   the order of their paths.
   */
  problems() {
    const result = [];
    const found  = new Set(this.#foundPaths());

    for (const [path, text] of this.#texts) {
      if (!found.has(path)) {
        result.push({ path, problem: 'missing' });
      } else if (readFileSync(join(this.#projectDir, path), 'utf-8') !== text) {
        result.push({ path, problem: 'out of date' });
      }
    }

    for (const path of found) {
      if (!this.#texts.has(path)) {
        result.push({ path, problem: 'left over' });
      }
    }

    return result.sort((a, b) => (a.path < b.path) ? -1 : 1);
  }

  /**
   * Makes the directory what it should be: writes each file which is missing
   * or out of date, and removes each which is left over.
   */
  write() {
    for (const { path, problem } of this.problems()) {
      const full = join(this.#projectDir, path);

      if (problem === 'left over') {
        rmSync(full);
      } else {
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, /** @type {string} */ (this.#texts.get(path)));
      }
    }
  }

  /**
   * Finds the files the directory has.
   *
   * @returns {Array<string>} Their paths, relative to the project directory.
   */
  #foundPaths() {
    let entries;

    try {
      entries = readdirSync(join(this.#projectDir, this.#dir),
        { recursive: true, withFileTypes: true });
    } catch (e) {
      if (/** @type {*} */ (e)?.code === 'ENOENT') {
        return [];
      }

      throw e;
    }

    return entries
      .filter((entry) => !entry.isDirectory())
      .map((entry) =>
        relative(this.#projectDir, join(entry.parentPath, entry.name))
          .split('\\')
          .join('/'));
  }

  static {
    Object.freeze(this);
  }
}
