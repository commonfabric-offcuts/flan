import {
  closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync,
  renameSync, rmdirSync, rmSync, statSync, writeFileSync
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** @typedef {import('./TidyPlan.js').TidyPlan} TidyPlan */

/**
 * Writer which carries out `TidyPlan`s on disk. Node-only.
 *
 * A run which is cut short, by an error or otherwise, loses nothing: at every
 * moment, each of a case's files is whole in at least one of the two places,
 * the case file and a file beside it. Files which move out are written
 * before the case file gives them up, and those which move in are removed only
 * once the case file has them. The case file itself is replaced in one step. It
 * is also moved in one step, into the case directory before anything else is
 * done, or out of it after everything else has been.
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
   * Carries out a plan. A file which is to be written beside the case file may
   * be there already, if it is identical, as an earlier run which was cut short
   * leaves one.
   *
   * @param {TidyPlan} plan The plan.
   * @throws {Error} Thrown if it cannot be done, with the path, relative to
   *   the conformance directory, of the file with the trouble.
   */
  carryOut(plan) {
    const { directoryForm, tidyPath } = plan;

    let path = plan.path;

    try {
      if (plan.changes && (path !== directoryForm)) {
        mkdirSync(dirname(this.#full(directoryForm)), { recursive: true });
        TidyWriter.#move(this.#full(path), this.#full(directoryForm));
      }

      for (const file of plan.filesToWrite) {
        path = file.path;

        if (path === directoryForm) {
          TidyWriter.#replace(
            this.#full(path), this.#full(plan.temporaryPath), file.text);
        } else {
          TidyWriter.#create(this.#full(path), file.text);
        }
      }

      for (path of plan.pathsToRemove) {
        rmSync(this.#full(path));
      }

      if (plan.changes && (tidyPath !== directoryForm)) {
        path = directoryForm;
        TidyWriter.#move(this.#full(path), this.#full(tidyPath));
        TidyWriter.#removeDirectory(dirname(this.#full(path)));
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
   * Makes a file beside the case file, unless it is there already.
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
   * Moves a file in one step, to where there must be none.
   *
   * @param {string} from The full path of the file.
   * @param {string} to The full path it is to have.
   * @throws {Error} Thrown if it cannot be done. The file is then where it was.
   */
  static #move(from, to) {
    // `renameSync()` would replace a file there. The file system may take two
    // different names for the same one, so there can be one even though the
    // suite has no file by this name.
    if (existsSync(to)) {
      throw new Error(`there is another file in its place: ${to}`);
    }

    renameSync(from, to);
  }

  /**
   * Removes a case directory which the case file has been moved out of, if
   * there is nothing else in it. What there can be is a file which the suite
   * passes over, such as a `.DS_Store`; the directory is then passed over too.
   *
   * @param {string} full The full path.
   * @throws {Error} Thrown if it is empty and cannot be removed.
   */
  static #removeDirectory(full) {
    if (readdirSync(full).length === 0) {
      rmdirSync(full);
    }
  }

  /**
   * Replaces a file in one step, by way of a temporary file, which does not
   * outlast a failure.
   *
   * @param {string} full The full path.
   * @param {string} temporary The full path of the temporary file.
   * @param {string} text The new text.
   * @throws {Error} Thrown if it cannot be done. The file is then as it was.
   */
  static #replace(full, temporary, text) {
    TidyWriter.#writeNew(temporary, text, statSync(full).mode);

    try {
      renameSync(temporary, full);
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
