import {
  existsSync, mkdirSync, readdirSync, rmSync, writeFileSync
} from 'node:fs';
import { basename, join } from 'node:path';

import { CaseFile } from './CaseFile.js';

/**
 * A generated area of the conformance suite, on disk: what the importers of the
 * `labs` fixtures write their cases into, and what is cleared before they do.
 * Each of its cases is a single file, and is named by a number or `rejects`.
 * Node-only.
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
   * Removes the case files that {@link GeneratedArea.write} made, so that no
   * case which is not made again is left. Anything else in the area stays: a
   * case by another name, and any directory, which the suite then reports if it
   * is also that of a case which is made again.
   *
   * @returns {number} How many case files were removed.
   */
  clear() {
    if (!existsSync(this.#dir)) {
      return 0;
    }

    const prefix = `${basename(this.#dir)}-`;
    let   count  = 0;

    for (const entry of readdirSync(this.#dir, { withFileTypes: true })) {
      const { name } = entry;

      if (entry.isFile()
          && name.startsWith(prefix) && name.endsWith(CaseFile.SUFFIX)
          && GeneratedArea.#WHAT_REGEX.test(
            name.slice(prefix.length, -CaseFile.SUFFIX.length))) {
        rmSync(join(this.#dir, name));
        count++;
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

    const name = `${basename(this.#dir)}-${what}${CaseFile.SUFFIX}`;

    mkdirSync(this.#dir, { recursive: true });
    writeFileSync(join(this.#dir, name), text);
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
