import {
  closeSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync,
  renameSync, rmdirSync, rmSync, statSync, writeFileSync
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { TidyPlan } from './TidyPlan.js';

/**
 * Writer which carries out `TidyPlan`s on disk. Node-only.
 *
 * A run which is cut short, by an error or otherwise, loses nothing: at every
 * moment, each of a case's files is whole in at least one of the two places,
 * the case file and the case directory. Files which move out are written
 * before the case file gives them up, and those which move in are removed only
 * once the case file has them. The case file itself is replaced in one step.
 */
export class TidyWriter {
  /** @type {string} The conformance directory. */
  #dir;

  /**
   * Constructs an instance.
   *
   * @param {string} dir The conformance directory.
   */
  constructor(dir) {
    this.#dir = dir;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Carries out a plan. An identical copy of a file which is to be written to
   * the case directory may be there already, as an earlier run which was cut
   * short leaves one.
   *
   * @param {TidyPlan} plan The plan.
   * @throws {Error} Thrown if it cannot be done, with the path, relative to
   *   the conformance directory, of the file with the trouble.
   */
  carryOut(plan) {
    const directory = TidyPlan.directoryOf(plan.path);
    let   path      = directory;

    try {
      if (plan.movedOut.length !== 0) {
        mkdirSync(this.#full(path), { recursive: true });
      }

      for (const file of plan.filesToWrite) {
        path = file.path;

        if (path === plan.path) {
          TidyWriter.#replace(this.#full(path), file.text);
        } else {
          TidyWriter.#create(this.#full(path), file.text);
        }
      }

      for (path of plan.pathsToRemove) {
        rmSync(this.#full(path));
      }

      path = directory;

      if (plan.movedIn.length !== 0) {
        TidyWriter.#removeIfEmpty(this.#full(path));
      }
    } catch (e) {
      const message = (e instanceof Error) ? e.message : String(e);
      throw new Error(`${path}: Cannot tidy this: ${message}`, { cause: e });
    }
  }

  /**
   * Gets the full path of a file.
   *
   * @param {string} path The path, relative to the conformance directory.
   * @returns {string} The full path.
   */
  #full(path) {
    return join(this.#dir, path);
  }

  //
  // Static members
  //

  /**
   * Makes a file of the case directory, unless it is there already.
   *
   * @param {string} full The full path.
   * @param {string} text The text.
   * @throws {Error} Thrown if it cannot be written, or if there is another
   *   file where it goes.
   */
  static #create(full, text) {
    try {
      TidyWriter.#writeNew(full, text, 0o666);
      return;
    } catch (e) {
      if (/** @type {{ code?: string }} */ (e).code !== 'EEXIST') {
        throw e;
      }
    }

    // The file system may take two different names for the same one, so the
    // name must be there exactly, too.
    const isThere = readdirSync(dirname(full)).includes(basename(full))
      && (readFileSync(full, 'utf-8') === text);

    if (!isThere) {
      throw new Error('there is another file in its place.');
    }
  }

  /**
   * Removes a case directory if it has no files. A `.DS_Store`, which
   * `loadFiles()` passes over, does not count as one, and goes with it.
   *
   * @param {string} full The full path.
   */
  static #removeIfEmpty(full) {
    const names = readdirSync(full);

    if (names.every((name) => name === '.DS_Store')) {
      for (const name of names) {
        rmSync(join(full, name));
      }

      rmdirSync(full);
    }
  }

  /**
   * Replaces a file in one step, by way of a temporary file beside it, which
   * does not outlast a failure.
   *
   * @param {string} full The full path.
   * @param {string} text The new text.
   * @throws {Error} Thrown if it cannot be done. The file is then as it was.
   */
  static #replace(full, text) {
    const target    = realpathSync(full);
    const temporary = join(dirname(target), `.${basename(target)}.tidying`);

    TidyWriter.#writeNew(temporary, text, statSync(target).mode);

    try {
      renameSync(temporary, target);
    } catch (e) {
      rmSync(temporary, { force: true });
      throw e;
    }
  }

  /**
   * Writes a file which must not exist, leaving nothing if it fails.
   *
   * @param {string} full The full path.
   * @param {string} text The text.
   * @param {number} mode The file's mode.
   * @throws {Error} Thrown if it cannot be written.
   */
  static #writeNew(full, text, mode) {
    const file = openSync(full, 'wx', mode);

    try {
      writeFileSync(file, text);
    } catch (e) {
      rmSync(full, { force: true });
      throw e;
    } finally {
      closeSync(file);
    }
  }

  static {
    Object.freeze(this);
  }
}
