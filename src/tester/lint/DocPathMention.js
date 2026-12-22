import { posix } from 'node:path';

/**
 * One mention, in the text of a file of the project, of the path of something
 * in `docs/`, written from the top of the project, as a comment names a page
 * of the docs. A path which begins elsewhere, such as a relative link's or a
 * URL's, is not one.
 */
export class DocPathMention {
  /** @type {number} The 1-based line it is on. */
  #line;

  /** @type {string} The path, as written, less any `.` which ends it. */
  #path;

  /**
   * Constructs an instance.
   *
   * @param {number} line The line.
   * @param {string} path The path.
   */
  constructor(line, path) {
    this.#line = line;
    this.#path = path;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {number} The 1-based line it is on. */
  get line() {
    return this.#line;
  }

  /** @returns {string} The path, as written, less any `.` which ends it. */
  get path() {
    return this.#path;
  }

  /**
   * Gets the paths, relative to the project directory, which this can mean: the
   * one it says, or, as a `README.md` may write it, one from the directory of
   * the file which it is in.
   *
   * @param {string} from The path of the file which it is in, relative to the
   *   project directory.
   * @returns {Array<string>} The paths.
   */
  targetsFrom(from) {
    return [
      posix.normalize(this.#path),
      posix.join(posix.dirname(from), this.#path)
    ];
  }

  //
  // Static members
  //

  /**
   * @type {RegExp} Matcher for a mention: at the start of a path, or after what
   * a template or a shell script puts there for the project directory
   * (`${projectDir}/docs/`).
   */
  static #MENTION_REGEX = /(?<=^|[^\w./-]|\}\/)(?:\.\/)?docs\/[\w./-]*/gm;

  /**
   * Finds the mentions in a file's text.
   *
   * @param {string} text The text.
   * @returns {Array<DocPathMention>} The mentions, in order.
   */
  static allIn(text) {
    return text.split('\n').flatMap((line, i) =>
      [...line.matchAll(DocPathMention.#MENTION_REGEX)].map(([path]) =>
        new DocPathMention(i + 1, path.replace(/\.+$/, ''))));
  }

  static {
    Object.freeze(this);
  }
}
