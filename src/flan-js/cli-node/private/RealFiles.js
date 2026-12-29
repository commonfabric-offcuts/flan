import * as fs from 'node:fs';
import process from 'node:process';

/** @typedef {import('@this/cli-common').FileKind} FileKind */
/** @typedef {import('@this/cli-common').PathEntry} PathEntry */

/**
 * What `LimitedFiles` needs of the host's file system: to look at a path one
 * name at a time, and to open a file by its real path. Each function throws
 * what Node does, an error whose `code` is the host's error code.
 */
export class RealFiles {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {number} The flag of an opening which follows no link. On macOS, that
   * is one for every name of the path (`O_NOFOLLOW_ANY` of its `fcntl.h`, which
   * Node has no name for, and which can't be combined with `O_NOFOLLOW`), so
   * that what is opened is just what is at the path checked. Elsewhere, it is
   * one for the last name.
   */
  static #NO_LINKS = (process.platform === 'darwin')
    ? 0x20000000
    : fs.constants.O_NOFOLLOW;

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
   * @returns {PathEntry} What there is.
   */
  static entryAt(path) {
    const stats = fs.lstatSync(path, { bigint: true });

    if (stats.isSymbolicLink()) {
      const target = fs.readlinkSync(path, { encoding: 'buffer' });

      return { kind: 'link', target: RealFiles.#textOf(target) };
    }

    return {
      kind:     RealFiles.#kindOf(stats),
      path:     RealFiles.realPathOf(path),
      identity: RealFiles.#identityOf(stats)
    };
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
   * Opens a file by its real path, and checks that what was opened is what is
   * there, and is allowed, in case anything on the way was changed after the
   * path was found.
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
    const fd = fs.openSync(path, flags | RealFiles.#NO_LINKS, 0o666);

    try {
      const real   = RealFiles.realPathOf(path);
      const opened = fs.fstatSync(fd, { bigint: true });

      if (!isAllowed(real)
          || (RealFiles.identityOf(real) !== RealFiles.#identityOf(opened))) {
        throw Object.assign(new Error('Not allowed'), { code: 'EACCES' });
      } else if (isTruncated && opened.isFile()) {
        fs.ftruncateSync(fd);
      }

      return fd;
    } catch (e) {
      fs.closeSync(fd);
      throw e;
    }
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
