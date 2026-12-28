import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

/**
 * The directory of Unicode's data files (`src/vendor/unicode/`), loaded and
 * checked: its `README.md` states the version of Unicode, once; its
 * `SHA256SUMS` lists every file of Unicode's, with its digest; and each file
 * of data states, in its heading, the version it is of. Node-only.
 */
export class UnicodeDataDir {
  /** @type {string} The version, such as `18.0.0`. */
  #version;

  /** @type {Map<string, string>} Each listed file's text, by its path. */
  #texts;

  /**
   * Constructs an instance.
   *
   * @param {string} version The version.
   * @param {Map<string, string>} texts Each listed file's text, by its path.
   */
  constructor(version, texts) {
    this.#version = version;
    this.#texts   = texts;

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The version of Unicode, in full, such as `18.0.0`. */
  get version() {
    return this.#version;
  }

  /**
   * Gets the text of a file.
   *
   * @param {string} path The file's path within the directory, with `/` as the
   *   separator.
   * @returns {string} The text.
   * @throws {Error} Thrown if no such file is listed.
   */
  textOf(path) {
    const text = this.#texts.get(path);

    if (text === undefined) {
      throw new Error(`Not a listed file of Unicode's data: ${path}`);
    }

    return text;
  }

  //
  // Static members
  //

  /** @type {string} The name of the file which states the version. */
  static #README = 'README.md';

  /** @type {string} The name of the file which lists the others. */
  static #SUMS = 'SHA256SUMS';

  /** @type {ReadonlyArray<string>} The two, which are not Unicode's. */
  static #OWN_FILES =
    Object.freeze([UnicodeDataDir.#README, UnicodeDataDir.#SUMS]);

  /**
   * @type {string} The name of the license, the one listed file which is not of
   * a version of Unicode.
   */
  static #LICENSE = 'license.txt';

  /**
   * Loads a directory, and checks it.
   *
   * @param {string} dir The directory.
   * @returns {Promise<UnicodeDataDir>} The directory's contents.
   * @throws {Error} Thrown if anything is wrong with it, with every problem
   *   which was found in the message, one to a line.
   */
  static async load(dir) {
    const readme   = await readFile(join(dir, UnicodeDataDir.#README), 'utf-8');
    const version  = UnicodeDataDir.versionIn(readme);
    const sums     = UnicodeDataDir.#sumsIn(
      await readFile(join(dir, UnicodeDataDir.#SUMS), 'utf-8'));
    const present  = await UnicodeDataDir.#pathsIn(dir);
    const texts    = new Map();
    const problems = [];

    for (const path of present) {
      if (!sums.has(path)) {
        problems.push(`${path}: not in \`${UnicodeDataDir.#SUMS}\`.`);
      }
    }

    for (const [path, sum] of sums) {
      if (!present.includes(path)) {
        problems.push(
          `${path}: in \`${UnicodeDataDir.#SUMS}\`, but there is no such file.`);
        continue;
      }

      const bytes = await readFile(join(dir, path));
      const text  = bytes.toString('utf-8');

      if (createHash('sha256').update(bytes).digest('hex') !== sum) {
        problems.push(
          `${path}: not the file which \`${UnicodeDataDir.#SUMS}\` lists.`);
      }

      if (path !== UnicodeDataDir.#LICENSE) {
        const stated = UnicodeDataDir.#headingVersionOf(text);

        if ((stated !== version) && (`${stated}.0` !== version)) {
          problems.push(`${path}: its heading has the version ${stated}, `
            + `and \`${UnicodeDataDir.#README}\` ${version}.`);
        }
      }

      texts.set(path, text);
    }

    if (problems.length !== 0) {
      throw new Error(problems.join('\n'));
    }

    return new UnicodeDataDir(version, texts);
  }

  /**
   * Gets the version which the directory's `README.md` states.
   *
   * @param {string} readme The text of the `README.md`.
   * @returns {string} The version, in full.
   * @throws {Error} Thrown if it does not state one, on a line of its own.
   */
  static versionIn(readme) {
    const matches = [...readme.matchAll(/^Version: (\d+\.\d+\.\d+)$/gm)];

    if (matches.length !== 1) {
      throw new Error(`${UnicodeDataDir.#README}: must have one line `
        + `\`Version: <major>.<minor>.<update>\`; got ${matches.length}.`);
    }

    return matches[0][1];
  }

  /**
   * Gets the version which a file of data has in its heading, the comment it
   * begins with: in the file's name there (`# EastAsianWidth-18.0.0.txt`), or
   * on a line for it (`# Version: 18.0`, which leaves out an update of `0`).
   *
   * @param {string} text The file's text.
   * @returns {?string} The version as written, or `null` if there is none.
   */
  static #headingVersionOf(text) {
    const heading = /^(?:#.*\n)*/.exec(text)?.[0] ?? '';
    const match   =
      /^# (?:\w+-|Version: )(\d+\.\d+(?:\.\d+)?)(?:\.txt)?$/m.exec(heading);

    return match?.[1] ?? null;
  }

  /**
   * Finds the files which are to be listed: every one in the directory, at
   * any depth, but the two which are this project's own.
   *
   * @param {string} dir The directory.
   * @returns {Promise<Array<string>>} Their paths within it, sorted, with `/`
   *   as the separator.
   */
  static async #pathsIn(dir) {
    const entries =
      await readdir(dir, { recursive: true, withFileTypes: true });

    return entries
      .filter((e) => e.isFile())
      .map((e) => relative(dir, join(e.parentPath, e.name)))
      .map((p) => p.split('\\').join('/'))
      .filter((p) => !UnicodeDataDir.#OWN_FILES.includes(p))
      .sort();
  }

  /**
   * Reads the list of the files.
   *
   * @param {string} text The text of the list, in the format of `shasum`.
   * @returns {Map<string, string>} Each file's digest, in hex, by its path.
   * @throws {Error} Thrown if a line is not in the format.
   */
  static #sumsIn(text) {
    const result = new Map();

    for (const line of text.trimEnd().split('\n')) {
      const match = /^([0-9a-f]{64}) {2}(\S+)$/.exec(line);

      if (match === null) {
        throw new Error(`${UnicodeDataDir.#SUMS}: malformed line: ${line}`);
      }

      result.set(match[2], match[1]);
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
