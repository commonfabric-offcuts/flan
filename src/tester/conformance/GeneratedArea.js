import {
  existsSync, mkdirSync, readdirSync, rmdirSync, rmSync, writeFileSync
} from 'node:fs';
import { basename, join } from 'node:path';

import { CaseFile } from './CaseFile.js';

/**
 * A generated area of the conformance suite, on disk: what the importers of the
 * `labs` fixtures write their cases into, and what is cleared before they do.
 * Each of its cases has a case file and no other file, and is named by a number
 * or `rejects`. Node-only.
 */
export class GeneratedArea {
  /** @type {string} The area's directory, named for the area. */
  #dir;

  /**
   * Constructs an instance.
   *
   * @param {string} dir The area's directory, whose name is the area's.
   */
  constructor(dir) {
    this.#dir = dir;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Removes the case files that {@link GeneratedArea.write} made, and their
   * directories, so that no case which is not made again is left. Anything else
   * in the area stays: a case by another name, and, in a generated case's
   * directory, any other file, which the suite then reports if the case is not
   * made again.
   *
   * @returns {number} How many case files were removed.
   */
  clear() {
    if (!existsSync(this.#dir)) {
      return 0;
    }

    const prefix = `${basename(this.#dir)}-`;
    let   count  = 0;

    for (const name of readdirSync(this.#dir)) {
      const caseDir  = join(this.#dir, name);
      const caseFile = join(caseDir, CaseFile.MAIN_NAME);

      if (!(name.startsWith(prefix)
          && GeneratedArea.#WHAT_REGEX.test(name.slice(prefix.length))
          && existsSync(caseFile))) {
        continue;
      }

      rmSync(caseFile);
      count++;

      if (readdirSync(caseDir).length === 0) {
        rmdirSync(caseDir);
      }
    }

    return count;
  }

  /**
   * Writes a case.
   *
   * @param {number|'rejects'} what What names the case, after the area: its
   *   number, or `rejects`.
   * @param {string} text The case file's text.
   */
  write(what, text) {
    if (!GeneratedArea.#WHAT_REGEX.test(`${what}`)) {
      throw new Error(`Not the name of a generated case: ${what}`);
    }

    const caseDir = join(this.#dir, `${basename(this.#dir)}-${what}`);

    mkdirSync(caseDir, { recursive: true });
    writeFileSync(join(caseDir, CaseFile.MAIN_NAME), text);
  }

  //
  // Static members
  //

  /** @type {RegExp} Matcher for what names a generated case. */
  static #WHAT_REGEX = /^(?:[1-9][0-9]*|rejects)$/;

  static {
    Object.freeze(this);
  }
}
