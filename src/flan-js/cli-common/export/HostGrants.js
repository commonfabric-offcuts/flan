import { FlanRuntimeError } from '@this/error';

/**
 * @typedef {{ openSource: Function, openOutput: Function, kindOf: Function,
 * subDirectory: Function }} FileOpener What a program's `fileSystem` reaches
 * files with, as `@this/std-core` has it.
 */

/**
 * What a command-line tool grants a program it runs from the host's I/O
 * environment, beyond its streams: the program's `stdin`, a byte source
 * which the tool shares, and the file opener of its `fileSystem`. Shared by
 * the tools, which grant them alike. A tool holds back its output, to write
 * it in batches, and each of these writes out what it holds before each
 * read, so that whoever reads the output sees what came before the read: a
 * prompt comes out before the program waits for an answer.
 */
export class HostGrants {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {string} The name of stdin, as a stream and in messages. */
  static #STDIN_NAME = 'stdin';

  /**
   * Gets the file opener of the program's `fileSystem`, made of the host's own
   * functions; or none, if the host has no way to open files to write, and then
   * the program has no `fileSystem`. A path is a path: `-` is the file of that
   * name, not stdin.
   *
   * @param {object} io The I/O environment.
   * @param {() => void} flush Function that writes out the output the tool
   *   holds, called before each read of a file opened to read.
   * @returns {?FileOpener} The opener, or `null` for none.
   */
  static fileOpenerOf(io, flush) {
    return (typeof io.openOutput === 'function')
      ? HostGrants.#fileOpenerOver(io, flush)
      : null;
  }

  /**
   * Gets stdin as a byte source which the tool and the program share: the
   * program's `stdin`, and what the tool reads stdin through where it reads
   * stdin itself (its input values, or a program given as `-`), so that
   * their reads take turns at the one stdin. Closing it, as the tool does
   * once it has read stdin, or as the program may, closes it for both: a read
   * of it after that is the error of a closed stream, and its `closed` is
   * `true` (which makes the program's stream closed too). If stdin cannot be
   * opened, there is none.
   *
   * @param {object} io The I/O environment, with its fact about stdin
   *   (`stdinIsTTY`), which the stream's `isTerminal` gives.
   * @param {() => void} flush Function that writes out the output the tool
   *   holds, called before each read.
   * @returns {?{ read: (buffer: Uint8Array) => number, close: () => void,
   *   closed: boolean, isTerminal: boolean }} The source, or `null` for
   *   none.
   */
  static stdinOf(io, flush) {
    let source;

    try {
      source = io.openSource('-');
    } catch {
      return null;
    }

    let closed = false;

    return Object.freeze({
      read: (/** @type {Uint8Array} */ buffer) => {
        if (closed) {
          throw FlanRuntimeError.streamClosed(HostGrants.#STDIN_NAME, true);
        }

        flush();
        return source.read(buffer);
      },
      close: () => {
        if (!closed) {
          closed = true;
          source.close?.();
        }
      },
      get closed() {
        return closed;
      },
      isTerminal: io.stdinIsTTY === true
    });
  }

  /**
   * Makes a file opener over what the host gives, or over the files which it
   * gives for a directory.
   *
   * @param {object} files What has the functions of an opener.
   * @param {() => void} flush Function that writes out the output the tool
   *   holds, called before each read of a file opened to read.
   * @returns {FileOpener} The opener.
   */
  static #fileOpenerOver(files, flush) {
    return Object.freeze({
      openSource: (/** @type {string} */ path) => {
        const source = files.openSource((path === '-') ? './-' : path);

        return Object.freeze({
          read: (/** @type {Uint8Array} */ buffer) => {
            flush();
            return source.read(buffer);
          },
          close: () => source.close?.()
        });
      },
      openOutput: (/** @type {string} */ path, /** @type {boolean} */ append) =>
        files.openOutput(path, append),
      kindOf: (/** @type {string} */ path) => files.kindOf(path),
      subDirectory: (/** @type {string} */ path,
          /** @type {boolean} */ followLinks) =>
        HostGrants.#fileOpenerOver(files.subDirectory(path, followLinks), flush)
    });
  }

  static {
    Object.freeze(this);
  }
}
