import * as fs from 'node:fs';
import process from 'node:process';

/** @typedef {import('@this/cli-common').FileKind} FileKind */
/** @typedef {import('@this/cli-common').PathEntry} PathEntry */

/**
 * What `LimitedFiles` needs of the host's file system: to look at a path one
 * name at a time, and to open a file by its real path. Each function throws
 * what Node does, an error whose `code` is the host's error code.
 *
 * Something else may move directories, or put links in their places, between
 * the finding of a real path and the opening of it. Where the host has
 * `/proc/self/fd`, as Linux does, the opening is in two steps, by way of a
 * descriptor of the directory which the file is in. What that is open on can't
 * change, and the host tells where it is before the file in it is opened. So
 * nothing is opened or made in any other directory. On macOS, the opening
 * follows no link in any part of the path, and what was opened is then compared
 * with what is at the path.
 */
export class RealFiles {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {string} The directory by which a host gives access to what a process
   * has open, by the descriptor.
   */
  static #DESCRIPTORS = '/proc/self/fd';

  /**
   * @type {boolean} Whether a file is opened by a descriptor of its directory.
   */
  static #isByDirectory =
    (process.platform === 'linux') && fs.existsSync(RealFiles.#DESCRIPTORS);

  /**
   * @type {number} The flag of an opening which follows no link. On macOS, that
   * is one for every name of the path (`O_NOFOLLOW_ANY` of its `fcntl.h`, which
   * Node has no name for, and which can't be combined with `O_NOFOLLOW`).
   * Elsewhere, it is one for the last name.
   */
  static #NO_LINKS = (process.platform === 'darwin')
    ? 0x20000000
    : fs.constants.O_NOFOLLOW;

  /**
   * @type {number} The flag of Linux's for an opening which is only for finding
   * other things by, and which needs no permission to read (`O_PATH` of its
   * `fcntl.h`, which Node has no name for).
   */
  static #ONLY_PATH = 0o10000000;

  /**
   * Gets the current directory's real path.
   *
   * @returns {string} The path.
   */
  static currentDirectory() {
    return RealFiles.realPathOf('.');
  }

  /**
   * Gets what there is at a path, with a link not followed.
   *
   * @param {string} path The path.
   * @returns {?PathEntry} What there is, or `null` if it can't be told: if a
   *   path isn't UTF-8, or if the host's real path is that of something else.
   *   macOS gives the wrong name for some things which have several by hard
   *   links.
   */
  static entryAt(path) {
    const stats = fs.lstatSync(path, { bigint: true });

    try {
      if (stats.isSymbolicLink()) {
        const target = fs.readlinkSync(path, { encoding: 'buffer' });

        return { kind: 'link', target: RealFiles.#textOf(target) };
      }

      const real     = RealFiles.realPathOf(path);
      const identity = RealFiles.#identityOf(stats);

      return (RealFiles.identityOf(real) === identity)
        ? { kind: RealFiles.#kindOf(stats), path: real, identity }
        : null;
    } catch (e) {
      if (typeof (/** @type {*} */ (e).code) === 'string') {
        return null;
      }

      throw e;
    }
  }

  /**
   * Gets the identity of what is at a path, with links followed.
   *
   * @param {string} path The path.
   * @returns {string} The identity.
   */
  static identityOf(path) {
    return RealFiles.#identityOf(fs.statSync(path, { bigint: true }));
  }

  /**
   * Opens a file to read, by its real path.
   *
   * @param {string} path The path.
   * @param {(path: string) => boolean} isAllowed Function which tells whether a
   *   real path is allowed.
   * @returns {number} The descriptor.
   */
  static openToRead(path, isAllowed) {
    return RealFiles.#open(path, fs.constants.O_RDONLY, isAllowed);
  }

  /**
   * Opens a file to write, by its real path, creating it if it is not there.
   *
   * @param {string} path The path.
   * @param {boolean} append Whether to append rather than truncate.
   * @param {(path: string) => boolean} isAllowed Function which tells whether a
   *   real path is allowed.
   * @returns {number} The descriptor.
   */
  static openToWrite(path, append, isAllowed) {
    const { O_APPEND, O_CREAT, O_WRONLY } = fs.constants;
    const flags = O_WRONLY | O_CREAT | (append ? O_APPEND : 0);

    return RealFiles.#open(path, flags, isAllowed, !append);
  }

  /**
   * Gets the real path of what is at a path, as the host has it: with the case
   * and the form of each name which the file system has for it.
   *
   * @param {string} path The path, of any form.
   * @returns {string} The real path.
   */
  static realPathOf(path) {
    return RealFiles.#textOf(
      fs.realpathSync.native(path, { encoding: 'buffer' }));
  }

  /**
   * Gets the identity of a file from what is known of it.
   *
   * @param {fs.BigIntStats} stats What is known.
   * @returns {string} The identity.
   */
  static #identityOf({ dev, ino }) {
    return `${dev}:${ino}`;
  }

  /**
   * Gets the kind of a file from what is known of it.
   *
   * @param {fs.BigIntStats} stats What is known.
   * @returns {FileKind} The kind.
   */
  static #kindOf(stats) {
    if (stats.isDirectory()) {
      return 'directory';
    }

    return stats.isFile() ? 'file' : 'other';
  }

  /**
   * Opens a file by its real path, and checks it.
   *
   * @param {string} path The path.
   * @param {number} flags How to open it.
   * @param {(path: string) => boolean} isAllowed Function which tells whether a
   *   real path is allowed.
   * @param {boolean} [isTruncated] Whether to truncate the file, once it is
   *   checked, if it is one which can be.
   * @returns {number} The descriptor.
   */
  static #open(path, flags, isAllowed, isTruncated = false) {
    /** @type {(fd: number, real: string, isThere: () => boolean) => number} */
    const finish = (fd, realPath, isStillThere) => {
      try {
        // In this order, a directory which was swapped for another, and then
        // put back, is found by one of the two.
        if (!isAllowed(realPath) || !isStillThere()) {
          throw RealFiles.#refusal();
        } else if (isTruncated && fs.fstatSync(fd).isFile()) {
          fs.ftruncateSync(fd);
        }

        return fd;
      } catch (e) {
        RealFiles.#closeUnused(fd);
        throw e;
      }
    };

    if (RealFiles.#isByDirectory && (path !== '/')) {
      return RealFiles.#openByDirectory(path, flags, finish);
    }

    const fd = fs.openSync(path, flags | RealFiles.#NO_LINKS, 0o666);
    let   realPath;
    let   identity;

    try {
      realPath = RealFiles.realPathOf(path);
      identity = RealFiles.#identityOf(fs.fstatSync(fd, { bigint: true }));
    } catch (e) {
      RealFiles.#closeUnused(fd);
      throw e;
    }

    return finish(fd, realPath,
      () => RealFiles.identityOf(realPath) === identity);
  }

  /**
   * Opens a file by a descriptor of the directory which it is in, once that is
   * known to be at the path which it should be.
   *
   * @param {string} path The file's real path, other than the root's.
   * @param {number} flags How to open it.
   * @param {(fd: number, realPath: string, isStillThere: () => boolean)
   *   => number} finish Function which checks the open file, and gives its
   *   descriptor.
   * @returns {number} The descriptor.
   */
  static #openByDirectory(path, flags, finish) {
    const { O_DIRECTORY, O_NOFOLLOW } = fs.constants;

    const at        = path.replace(/[/]$/, '').lastIndexOf('/');
    const directory = path.slice(0, at) || '/';
    const dirFd     = fs.openSync(
      directory, RealFiles.#ONLY_PATH | O_DIRECTORY | O_NOFOLLOW);

    try {
      const self         = `${RealFiles.#DESCRIPTORS}/${dirFd}`;
      const isStillThere = () => RealFiles.#textOf(
        fs.readlinkSync(self, { encoding: 'buffer' })) === directory;

      if (!isStillThere()) {
        throw RealFiles.#refusal();
      }

      const fd = fs.openSync(
        `${self}/${path.slice(at + 1)}`, flags | O_NOFOLLOW, 0o666);

      return finish(fd, path, isStillThere);
    } finally {
      RealFiles.#closeUnused(dirFd);
    }
  }

  /**
   * Closes a descriptor which no file of a program's is to be read or written
   * by. Nothing is lost if that fails, so a failure isn't reported.
   *
   * @param {number} fd The descriptor.
   */
  static #closeUnused(fd) {
    try {
      fs.closeSync(fd);
    } catch {
      // It was only for finding out about the file.
    }
  }

  /**
   * Makes the error for a file which isn't the one which it should be.
   *
   * @returns {Error} The error.
   */
  static #refusal() {
    return Object.assign(new Error('Not allowed'), { code: 'EACCES' });
  }

  /**
   * Gets the text of a path which the host gave.
   *
   * @param {Uint8Array} bytes The path's bytes.
   * @returns {string} The text.
   * @throws {Error} Thrown if it isn't UTF-8, with the code `EILSEQ`. If it
   *   were decoded in any other way, the text could be another file's path.
   */
  static #textOf(bytes) {
    try {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
        .decode(bytes);
    } catch (e) {
      if (!(e instanceof TypeError)) {
        throw e;
      }

      throw Object.assign(new Error('Not UTF-8'), { code: 'EILSEQ' });
    }
  }

  static {
    Object.freeze(this);
  }
}
