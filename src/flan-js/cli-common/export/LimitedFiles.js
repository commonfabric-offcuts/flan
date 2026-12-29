import { PathFailure } from '#p/PathFailure';
import { PathText } from '#p/PathText';
import { PathWalk } from '#p/PathWalk';

/** @typedef {import('#p/PathWalk').Step} Step */

/**
 * @typedef {'file'|'directory'|'other'} FileKind What there is at a path, as
 * `@this/std-core` has it.
 */

/**
 * @typedef {{ kind: 'link', target: string }
 * |{ kind: FileKind, path: string, identity: string }} PathEntry What there is
 * of a name in a directory, with a link not followed. For a link, it has what
 * the link leads to, as written. For anything else, it has the real path, as
 * the host itself would write it (with the case of its letters, say), and an
 * identity, which is the same for two paths just if they are of one thing.
 */

/**
 * @typedef {{ names: ReadonlyArray<string>, realPath: string, identity: string,
 * followLinks: boolean }} Limit A limit to a directory: the names in the
 * directory's own path from the root, as it was given, without any `.`; its
 * real path and its identity at the time; and whether a link in it may lead out
 * of it. Neither of those two is enough by itself. Another directory may be put
 * at the real path, and the directory may be moved elsewhere.
 */

/**
 * @typedef {object} LimitHost What a host gives, for its files to be limited to
 * a directory. Each of its functions throws, for a failure, an error whose
 * `code` is the host's error code. A path called a real one begins with `/`,
 * and has no links in it.
 * @property {() => string} currentDirectory Gets the current directory's real
 *   path.
 * @property {(path: string) => ?PathEntry} entryAt Gets what there is at a
 *   path, which is a real one but for its last name. That may be a link's, or
 *   `.` or `..`. It gives `null` if there is something, but the host can't tell
 *   for sure what a link leads to, or what the real path is.
 * @property {(path: string) => string} identityOf Gets the identity of what is
 *   at a path of any form, with links followed.
 * @property {(path: string) => string} realPathOf Gets the real path of what is
 *   at a path of any form.
 * @property {(path: string, isAllowed: (path: string) => boolean) => object}
 *   openRealSource Opens a file to read, as a `FileOpener` does, by its real
 *   path. It follows no link, if the host has a way not to. If the real path of
 *   what it opened is not allowed, that is a failure with the code `EACCES`.
 * @property {(path: string, append: boolean,
 *   isAllowed: (path: string) => boolean) => object} openRealOutput Opens a
 *   file to write, likewise. It empties the file only once it has checked it.
 */

/**
 * A host's files, limited to a directory, or to several, each within the one
 * before: a `FileOpener` which takes the same paths as without the limits, and
 * reaches only what is at or under each of the directories. With a path, it
 * does just what the host does, or else fails with `EACCES`. This is the one
 * place where it is decided whether a path is within a limit.
 *
 * A path has two parts:
 *
 * * The first has to be the directory's own path, by its text, once both are
 *   made into paths from the root. No `..` is taken out of either. Nothing is
 *   looked at to decide that, so a path which doesn't begin so shows nothing.
 *   The directory's own path has to lead to where it did when the limit was
 *   made, or else every path is a failure.
 * * The rest is walked from the directory's real path, by `PathWalk`, which
 *   keeps to it.
 *
 * What is opened is what the walk came to. The host has to agree that the whole
 * path leads to the same thing.
 */
export class LimitedFiles {
  /** @type {LimitHost} The host. */
  #host;

  /**
   * @type {ReadonlyArray<Limit>} The limits, at least one. The names of each
   * begin with those of the one before.
   */
  #limits;

  /**
   * Constructs an instance. Use {@link LimitedFiles.subDirectoryOf}.
   *
   * @param {LimitHost} host The host.
   * @param {ReadonlyArray<Limit>} limits The limits.
   */
  constructor(host, limits) {
    this.#host   = host;
    this.#limits = Object.freeze([...limits]);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Tells what is at a path.
   *
   * @param {string} path The path.
   * @returns {?FileKind} What it is, or `null` for nothing.
   * @throws {PathFailure} Thrown if it can't be told, or is past a limit.
   */
  kindOf(path) {
    const { code, walk } = this.#find(path);

    if (code === null) {
      return /** @type {FileKind} */ (/** @type {PathWalk} */ (walk).kind);
    } else if (LimitedFiles.#NOTHING_CODES.includes(code)) {
      return null;
    }

    throw new PathFailure(code);
  }

  /**
   * Opens a file to write.
   *
   * @param {string} path The path.
   * @param {boolean} append Whether to append rather than truncate.
   * @returns {object} The open file.
   * @throws {*} Thrown if it can't be opened, or is past a limit.
   */
  openOutput(path, append) {
    const { code, walk } = this.#find(path);
    const outputPath     = walk?.outputPath ?? null;

    if ((code === null) && (walk?.kind === 'directory')) {
      throw new PathFailure('EISDIR');
    }

    // If there's nothing there, the opening makes the file, or tells why it
    // can't.
    if ((outputPath === null)
        || ((code !== null) && !LimitedFiles.#NOTHING_CODES.includes(code))) {
      throw new PathFailure(/** @type {string} */ (code));
    }

    return this.#host.openRealOutput(outputPath, append, this.#isAllowed);
  }

  /**
   * Opens a file to read.
   *
   * @param {string} path The path.
   * @returns {object} The open file.
   * @throws {*} Thrown if it can't be opened, or is past a limit.
   */
  openSource(path) {
    return this.#host.openRealSource(
      this.#findElseThrow(path).realPath, this.#isAllowed);
  }

  /**
   * Makes files which are limited to a directory, besides these ones' limits.
   *
   * @param {string} path The directory's path.
   * @param {boolean} followLinks Whether a link in the directory may lead out
   *   of it.
   * @returns {LimitedFiles} The files.
   * @throws {PathFailure} Thrown if there is no directory at the path, or if it
   *   is past a limit.
   */
  subDirectory(path, followLinks) {
    const { identity, kind, realPath } = this.#findElseThrow(path);

    if (kind !== 'directory') {
      throw new PathFailure('ENOTDIR');
    }

    const names = LimitedFiles.#namesFromRootOf(this.#host, path)
      .filter((name) => name !== '.');

    return new LimitedFiles(this.#host,
      [...this.#limits, { names, realPath, identity, followLinks }]);
  }

  /**
   * Finds what is at a path, by a walk of it, and checks that against what the
   * host makes of the path.
   *
   * @param {string} path The path.
   * @returns {{ code: ?string, walk: ?PathWalk }} The host's error code, or
   *   `null` if there is something at the path; and the walk, or `null` if no
   *   file could have such a path.
   * @throws {PathFailure} Thrown if the path is past a limit, or if the host
   *   makes anything else of it.
   */
  #find(path) {
    if (path === '') {
      return { code: 'ENOENT', walk: null };
    } else if (path.includes('\0')) {
      return { code: 'EINVAL', walk: null };
    }

    const [limit] = this.#limits;
    const steps   = this.#stepsOf(path);

    if (!LimitedFiles.#isAt(this.#host, limit, `/${limit.names.join('/')}`)) {
      throw new PathFailure(PathFailure.OUTSIDE);
    }

    const walk = new PathWalk(this.#host, limit, steps, path.endsWith('/'));
    /** @type {?string} */
    let   code     = null;
    /** @type {?string} */
    let   identity = null;

    // The walk either kept to the limits all the way, or stopped where the host
    // has to stop too. So to ask the host about the whole path shows nothing of
    // what is past a limit.
    try {
      identity = this.#host.identityOf(path);
    } catch (e) {
      code = PathFailure.codeOf(e);
    }

    // The host may still go by fewer links than the walk, or take only a
    // shorter path. If it makes anything else of the path, then something was
    // changed meanwhile, or the walk isn't as the host's own.
    const isAgreed = (code === null)
      ? ((walk.code === null) && (identity === walk.identity))
      : ((code === walk.code) || LimitedFiles.#HOST_LIMIT_CODES.includes(code));

    if (!isAgreed) {
      throw new PathFailure(PathFailure.OUTSIDE);
    }

    return { code, walk };
  }

  /**
   * Finds what is at a path where there has to be something.
   *
   * @param {string} path The path.
   * @returns {PathWalk} The walk to it.
   * @throws {PathFailure} Thrown if there is nothing, or if the path is past a
   *   limit.
   */
  #findElseThrow(path) {
    const { code, walk } = this.#find(path);

    if (code !== null) {
      throw new PathFailure(code);
    }

    return /** @type {PathWalk} */ (walk);
  }

  /**
   * @returns {(path: string) => boolean} Whether the real path of an open file
   * is allowed, with each limit's directory still there.
   */
  get #isAllowed() {
    return (path) => this.#limits.every((limit) =>
      (limit.followLinks || PathText.isWithin(limit.realPath, path))
        && LimitedFiles.#isAt(this.#host, limit, limit.realPath));
  }

  /**
   * Gets the steps by which to walk a path from the first limit's directory.
   *
   * @param {string} path The path, not empty.
   * @returns {Array<Step>} The steps, in which each other limit begins after
   *   the last name of its directory's own path.
   * @throws {PathFailure} Thrown if the path doesn't begin with the names of
   *   every limit.
   */
  #stepsOf(path) {
    const [first, ...others] = this.#limits;
    const names              = LimitedFiles.#namesFromRootOf(this.#host, path);
    const plainNames         = names.filter((name) => name !== '.');
    /** @type {Array<Step>} */
    const steps              = [];
    let   count              = 0;

    if (this.#limits.some((limit) =>
      limit.names.some((name, index) => name !== plainNames[index]))) {
      throw new PathFailure(PathFailure.OUTSIDE);
    }

    const beginLimits = () => {
      while ((others.length !== 0) && (others[0].names.length === count)) {
        steps.push({ limit: /** @type {Limit} */ (others.shift()) });
      }
    };

    for (const name of names) {
      const isBeneath = (count >= first.names.length);

      if (isBeneath) {
        beginLimits();
        steps.push({ name, isInLink: false });
      }

      count += (name === '.') ? 0 : 1;
    }

    beginLimits();

    return steps;
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} The codes for a path which is past what the
   * host takes, in links or in length.
   */
  static #HOST_LIMIT_CODES = Object.freeze(['ELOOP', 'ENAMETOOLONG']);

  /** @type {ReadonlyArray<string>} The codes for nothing being at a path. */
  static #NOTHING_CODES = Object.freeze(['ENOENT', 'ENOTDIR']);

  /**
   * Makes files which are limited to a directory, over a host's own.
   *
   * @param {LimitHost} host The host.
   * @param {string} path The directory's path.
   * @param {boolean} followLinks Whether a link in the directory may lead out
   *   of it.
   * @returns {LimitedFiles} The files.
   * @throws {PathFailure} Thrown if there is no directory at the path.
   */
  static subDirectoryOf(host, path, followLinks) {
    if (path === '') {
      throw new PathFailure('ENOENT');
    } else if (path.includes('\0')) {
      throw new PathFailure('EINVAL');
    }

    let realPath;
    let entry;

    try {
      // This gives the host's own failure for the path as it is given.
      host.identityOf(path);
      realPath = host.realPathOf(path);
      entry    = host.entryAt(realPath);
    } catch (e) {
      throw new PathFailure(PathFailure.codeOf(e));
    }

    if ((entry === null) || (entry.kind === 'link')) {
      throw new PathFailure(PathFailure.OUTSIDE);
    } else if (entry.kind !== 'directory') {
      throw new PathFailure('ENOTDIR');
    }

    const { identity } = entry;
    const names        = LimitedFiles.#namesFromRootOf(host, path)
      .filter((name) => name !== '.');

    return new LimitedFiles(
      host, [{ names, realPath, identity, followLinks }]);
  }

  /**
   * Tells whether a path leads to a limit's directory: to the same place, and
   * to the same directory there.
   *
   * @param {LimitHost} host The host.
   * @param {Limit} limit The limit.
   * @param {string} path The path.
   * @returns {boolean} Whether it does.
   */
  static #isAt(host, { identity, realPath }, path) {
    try {
      return (host.realPathOf(path) === realPath)
        && (host.identityOf(path) === identity);
    } catch (e) {
      // There's nothing there. This throws any other failure again.
      PathFailure.codeOf(e);
      return false;
    }
  }

  /**
   * Gets the names in a path once it is made into one from the root, by the
   * current directory.
   *
   * @param {LimitHost} host The host.
   * @param {string} path The path.
   * @returns {Array<string>} The names, `.` and `..` included.
   * @throws {PathFailure} Thrown if there is no current directory.
   */
  static #namesFromRootOf(host, path) {
    const names = PathText.namesOf(path);

    if (path.startsWith('/')) {
      return names;
    }

    try {
      return [...PathText.namesOf(host.currentDirectory()), ...names];
    } catch (e) {
      PathFailure.codeOf(e);
      throw new PathFailure(PathFailure.OUTSIDE);
    }
  }

  static {
    Object.freeze(this);
  }
}
