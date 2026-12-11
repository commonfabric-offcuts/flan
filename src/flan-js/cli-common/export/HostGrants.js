/**
 * What a command-line tool grants a program it runs from the host's I/O
 * environment, beyond its streams: the program's `stdin`, a byte source,
 * and the file opener of its `fileSystem`. Shared by the tools, which grant
 * them alike.
 */
export class HostGrants {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {{ read: (buffer: Uint8Array) => number }} A byte source which has
   * ended, for `stdin` when the tool has read stdin itself (to its end).
   */
  static ENDED_SOURCE = Object.freeze({ read: () => 0 });

  /**
   * @type {{ read: (buffer: Uint8Array) => number, closed: boolean }} A byte
   * source which is closed, for `stdin` when the tool has read a program
   * from stdin, and closed it once that read was done: the stream made of it
   * is closed from the start, so that a read of it is an error, not the end
   * of the input.
   */
  static CLOSED_SOURCE = Object.freeze({ read: () => 0, closed: true });

  /**
   * Gets the file opener of the program's `fileSystem`: the host's opens,
   * if it has a way to open files to write; otherwise none, and the program
   * has no `fileSystem`. A path is a path: `-` is the file of that name, not
   * stdin.
   *
   * @param {object} io The I/O environment.
   * @returns {?{ openSource: Function, openOutput: Function }} The opener,
   *   or `null` for none.
   */
  static fileOpenerOf(io) {
    if (typeof io.openOutput !== 'function') {
      return null;
    }

    return Object.freeze({
      openSource: (/** @type {string} */ path) =>
        io.openSource((path === '-') ? './-' : path),
      openOutput: (/** @type {string} */ path, /** @type {boolean} */ append) =>
        io.openOutput(path, append)
    });
  }

  /**
   * Gets the byte source of the program's `stdin`: stdin, opened as a file
   * named `-` is; or, if the tool reads stdin itself, a source which has
   * ended, stdin being the tool's to read to its end. If stdin cannot be
   * opened, the program has no `stdin`.
   *
   * @param {boolean} toolReadsStdin Whether the tool reads stdin itself.
   * @param {object} io The I/O environment, with its fact about stdin
   *   (`stdinIsTTY`), which the stream's `isTerminal` gives.
   * @returns {?{ read: (buffer: Uint8Array) => number,
   *   isTerminal?: boolean }} The source, or `null` for none.
   */
  static stdinOf(toolReadsStdin, io) {
    if (toolReadsStdin) {
      return HostGrants.ENDED_SOURCE;
    }

    let source;

    try {
      source = io.openSource('-');
    } catch {
      return null;
    }

    if (!io.stdinIsTTY) {
      return source;
    }

    return Object.freeze({
      read:       (/** @type {Uint8Array} */ buffer) => source.read(buffer),
      close:      () => source.close?.(),
      isTerminal: true
    });
  }

  static {
    Object.freeze(this);
  }
}
