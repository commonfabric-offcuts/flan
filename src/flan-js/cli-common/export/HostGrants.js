import { FlanRuntimeError } from '@this/error';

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
   * Gets the file opener of the program's `fileSystem`: the host's opens and
   * its `kindOf()`, if it has that and a way to open files to write; otherwise
   * none, and the program has no `fileSystem`. A path is a path: `-` is the
   * file of that name, not stdin.
   *
   * @param {object} io The I/O environment.
   * @param {() => void} flush Function that writes out the output the tool
   *   holds, called before each read of a file opened to read.
   * @returns {?{ openSource: Function, openOutput: Function,
   *   kindOf: Function }} The opener, or `null` for none.
   */
  static fileOpenerOf(io, flush) {
    if ((typeof io.openOutput !== 'function')
        || (typeof io.kindOf !== 'function')) {
      return null;
    }

    return Object.freeze({
      openSource: (/** @type {string} */ path) => {
        const source = io.openSource((path === '-') ? './-' : path);

        return Object.freeze({
          read: (/** @type {Uint8Array} */ buffer) => {
            flush();
            return source.read(buffer);
          },
          close: () => source.close?.()
        });
      },
      openOutput: (/** @type {string} */ path, /** @type {boolean} */ append) =>
        io.openOutput(path, append),
      kindOf: (/** @type {string} */ path) => io.kindOf(path)
    });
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

  static {
    Object.freeze(this);
  }
}
