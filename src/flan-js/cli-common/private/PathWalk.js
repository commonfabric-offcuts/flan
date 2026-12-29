import { PathFailure } from '#p/PathFailure';
import { PathText } from '#p/PathText';

/** @typedef {import('#x/LimitedFiles').Limit} Limit */
/** @typedef {import('#x/LimitedFiles').LimitHost} LimitHost */
/**
 * @typedef {{ limit: Limit }|{ name: string, isInLink: boolean }} Step A step
 *   of a walk. Either a limit begins, where the walk has come to its directory;
 *   or the walk goes by a name, which is in what a link leads to, or else in
 *   the path itself.
 */

/**
 * The walk of a path, a name at a time, as a host itself resolves one, which
 * keeps to some limits. It begins at the directory of the first limit. It
 * throws a `PathFailure` with the code `PathFailure.OUTSIDE` before it asks the
 * host about anything which a limit doesn't let it reach, so it can't show
 * whether that is there.
 *
 * Each step has to be at a limit's directory or under it, as the flag
 * `RESOLVE_BENEATH` of Linux's `openat2()` has it. So a `..` can't go above the
 * directory, even if the path then comes back, and nor can a link. A link which
 * leads to a path from the root goes above it, wherever that path leads.
 *
 * If a limit is one with links followed, a link may lead out of its directory,
 * and so may a further link there. A `..` in the path itself still can't go
 * above the directory, or go up from anywhere outside it. So whoever makes the
 * links chooses what can be reached by them, and a program, which chooses the
 * path and has no way to make a link, can't go anywhere else.
 */
export class PathWalk {
  /** @type {LimitHost} The host. */
  #host;

  /** @type {Array<Limit>} The limits which have begun. */
  #limits = [];

  /** @type {Array<Step>} The steps still to take. */
  #steps;

  /** @type {boolean} Whether only a directory can be at the path. */
  #isDirectory;

  /** @type {string} The real path which the walk has come to. */
  #at;

  /** @type {string} What is there, as a `FileKind`. */
  #kind;

  /** @type {string} The host's identity of what is there. */
  #identity;

  /** @type {number} How many links the walk has gone by. */
  #linkCount = 0;

  /**
   * @type {?string} The host's error code for the failure which stopped the
   * walk, or `null` for none.
   */
  #code = null;

  /**
   * @type {boolean} Whether the walk's failure, if any, is at the path's last
   * name, so that there could be a file of that name.
   */
  #isAtLastName = true;

  /**
   * Constructs an instance, and does the walk.
   *
   * @param {LimitHost} host The host.
   * @param {Limit} limit The first limit.
   * @param {ReadonlyArray<Step>} steps The steps to take from its directory.
   * @param {boolean} isDirectory Whether the path has a `/` at its end, so that
   *   only a directory can be there.
   * @throws {PathFailure} Thrown if the path is past a limit.
   */
  constructor(host, limit, steps, isDirectory) {
    const { realPath } = limit;
    const entry        = /** @type {*} */ (host.entryAt(realPath));

    this.#host        = host;
    this.#steps       = [{ limit }, ...steps];
    this.#isDirectory = isDirectory;
    this.#at          = realPath;
    this.#kind        = entry.kind;
    this.#identity    = entry.identity;

    this.#walk();
    Object.seal(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {?string} The host's error code, if there is nothing at the path
   * or the walk couldn't go on; or `null` if there is something.
   */
  get code() {
    return this.#code;
  }

  /** @returns {string} The host's identity of what is at the path. */
  get identity() {
    return this.#identity;
  }

  /** @returns {string} What is at the path, as a `FileKind`. */
  get kind() {
    return this.#kind;
  }

  /**
   * @returns {?string} The path to open to write, with no links in it: that of
   * what is there or, if nothing is, that which a new file will have. It is
   * `null` if there can't be a file at the path.
   */
  get outputPath() {
    if (!this.#isAtLastName) {
      return null;
    }

    return this.#isDirectory ? PathText.join(this.#at, '') : this.#at;
  }

  /** @returns {string} The real path of what is at the path. */
  get realPath() {
    return this.#at;
  }

  /**
   * Begins a limit, at its directory.
   *
   * @param {Limit} limit The limit.
   * @throws {PathFailure} Thrown if the walk has come to anything else.
   */
  #begin(limit) {
    if (limit.realPath !== this.#at) {
      throw new PathFailure(PathFailure.OUTSIDE);
    }

    this.#limits.push(limit);
  }

  /**
   * Goes by one name.
   *
   * @param {string} name The name.
   * @param {boolean} isInLink Whether it is in what a link leads to.
   * @throws {PathFailure} Thrown if that would be past a limit.
   */
  #goBy(name, isInLink) {
    if ((name === '..') && !this.#mayGoUp(isInLink)) {
      throw new PathFailure(PathFailure.OUTSIDE);
    }

    const next = PathText.join(this.#at, name);
    let   entry;

    try {
      entry = this.#host.entryAt(next);
    } catch (e) {
      this.#code = PathFailure.codeOf(e);

      if ((this.#steps.length === 0) && (name !== '.') && (name !== '..')) {
        this.#at = next;
      } else {
        this.#isAtLastName = false;
      }

      return;
    }

    if (entry.kind === 'link') {
      this.#goByLink(entry.target);
    } else {
      this.#at       = entry.path;
      this.#kind     = entry.kind;
      this.#identity = entry.identity;
    }
  }

  /**
   * Goes by a link, by putting the steps of what it leads to before those still
   * to be taken.
   *
   * @param {string} target What it leads to.
   * @throws {PathFailure} Thrown if that is a path from the root, and a limit
   *   doesn't let a link lead out.
   */
  #goByLink(target) {
    if (target.startsWith('/')) {
      if (!this.#limits.every(({ followLinks }) => followLinks)) {
        throw new PathFailure(PathFailure.OUTSIDE);
      }

      this.#at = '/';
    }

    this.#linkCount++;

    if (this.#linkCount > PathWalk.#MAX_LINKS) {
      this.#code         = 'ELOOP';
      this.#isAtLastName = false;
      return;
    }

    this.#isDirectory ||= (this.#steps.length === 0) && target.endsWith('/');
    // The `.` is for a link to the root, which has no names.
    this.#steps.unshift(...['.', ...PathText.namesOf(target)]
      .map((name) => ({ name, isInLink: true })));
  }

  /**
   * Tells whether every limit lets the walk go by a `..` from where it is.
   *
   * @param {boolean} isInLink Whether the `..` is in what a link leads to.
   * @returns {boolean} Whether they do.
   */
  #mayGoUp(isInLink) {
    const at = this.#at;

    return this.#limits.every(({ realPath, followLinks }) =>
      ((at !== realPath) && PathText.isWithin(realPath, at))
        || (followLinks && isInLink));
  }

  /**
   * Does the walk.
   *
   * @throws {PathFailure} Thrown if the path is past a limit.
   */
  #walk() {
    while ((this.#code === null) && (this.#steps.length !== 0)) {
      const step = /** @type {Step} */ (this.#steps.shift());

      if ('limit' in step) {
        this.#begin(step.limit);
      } else {
        this.#goBy(step.name, step.isInLink);
      }
    }

    if (this.#steps.some((step) => 'limit' in step)) {
      // The walk didn't come to that limit's directory.
      throw new PathFailure(PathFailure.OUTSIDE);
    } else if ((this.#code === null) && this.#isDirectory
        && (this.#kind !== 'directory')) {
      this.#code = 'ENOTDIR';
    }
  }

  //
  // Static members
  //

  /**
   * @type {number} How many links the walk goes by before it takes them to lead
   * around in a circle, which is more than a host does. Where there are fewer
   * than this, but too many for the host, the host's own failure is the one
   * reported (see `LimitedFiles`).
   */
  static #MAX_LINKS = 100;

  static {
    Object.freeze(this);
  }
}
