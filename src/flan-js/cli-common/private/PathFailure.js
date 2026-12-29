import { FlanRuntimeError } from '@this/error';

/**
 * A failure to reach what is at a path, with a host's error code, as a
 * `FileOpener` throws one. Whichever method of a file system called for the
 * path makes its own error of it.
 */
export class PathFailure extends Error {
  /** @type {string} The error code. */
  #code;

  /**
   * Constructs an instance.
   *
   * @param {string} code The error code, such as `ENOENT`.
   */
  constructor(code) {
    super(code);

    this.name  = 'PathFailure';
    this.#code = code;
  }

  //
  // Instance members
  //

  /** @returns {string} The error code. */
  get code() {
    return this.#code;
  }

  //
  // Static members
  //

  /**
   * @type {string} The error code for a path which is past a limit: that of
   * POSIX for what a process may not use.
   */
  static OUTSIDE = 'EACCES';

  /**
   * Gets the error code from what a host threw.
   *
   * @param {*} error What it threw.
   * @returns {string} The code.
   * @throws {*} Thrown as it is, if it is a failure of the engine, or if it has
   *   no code.
   */
  static codeOf(error) {
    const code = error?.code;

    if (FlanRuntimeError.isEngineError(error) || (typeof code !== 'string')) {
      throw error;
    }

    return code;
  }

  static {
    Object.freeze(this);
  }
}
