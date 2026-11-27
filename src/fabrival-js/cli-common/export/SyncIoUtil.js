import { FabrivalArgumentError } from '@this/fabrival';

/**
 * Synchronous reading and writing through a descriptor that may be
 * non-blocking, as a pipe on stdin or stdout is when the process that made
 * it leaves it so: a read that waits until there is input, and a write that
 * waits until all of it is taken. A descriptor that has nothing to give or no
 * room to take reports `EAGAIN`, and the operation pauses and tries again,
 * each pause in a row twice as long as the one before, up to a bound, so that
 * a long wait is not a busy loop.
 *
 * The caller passes in the descriptor calls and the pause, so that this
 * class stays runtime-neutral and is tested without a descriptor; the CLI
 * (`bin/fvi.js`) supplies the real ones.
 */
export class SyncIoUtil {
  //
  // Static members
  //

  /**
   * @type {number} How long to pause, in milliseconds, the first time in a
   * row that a descriptor has nothing to give or no room to take. Short,
   * because a busy reader drains a full pipe quickly, and a long first pause
   * at every full pipe (every 64 KiB or so) would cap the rate of output
   * well below that of writing to a file.
   */
  static #WAIT_INITIAL_MSEC = 0.25;

  /** @type {number} The longest pause, in milliseconds. */
  static #WAIT_MAX_MSEC = 500;

  /**
   * Reads some bytes, waiting until at least one is available or the input
   * ends.
   *
   * @param {() => number} readOnce Reads once from the descriptor, returning
   *   how many bytes were read (`0` at the end of the input), or throwing an
   *   error with a `code`.
   * @param {(msec: number) => void} pause Pauses for the given time.
   * @returns {number} How many bytes were read; `0` at the end of the input.
   * @throws {Error} Thrown on a read failure: what `readOnce` threw.
   */
  static readSome(readOnce, pause) {
    SyncIoUtil.#checkFunctions(readOnce, 'readOnce', pause);

    let waitMsec = SyncIoUtil.#WAIT_INITIAL_MSEC;

    for (;;) {
      try {
        return readOnce();
      } catch (e) {
        switch (e.code) {
          case 'EAGAIN': {
            // A non-blocking input with nothing to read yet.
            pause(waitMsec);
            waitMsec = SyncIoUtil.#nextWait(waitMsec);
            break;
          }

          case 'EOF': {
            // How some platforms report the end of a console input.
            return 0;
          }

          default: {
            throw e;
          }
        }
      }
    }
  }

  /**
   * Writes all of some bytes, however many calls that takes: a write to a
   * pipe takes only what the pipe has room for.
   *
   * @param {Uint8Array} bytes The bytes.
   * @param {(bytes: Uint8Array, offset: number, length: number) => number}
   *   writeOnce Writes once to the descriptor from the given part of
   *   `bytes`, returning how many bytes were taken, or throwing an error with
   *   a `code`.
   * @param {(msec: number) => void} pause Pauses for the given time.
   * @throws {Error} Thrown on a write failure: what `writeOnce` threw, such
   *   as `EPIPE` when the reader has gone away.
   */
  static writeAll(bytes, writeOnce, pause) {
    if (!(bytes instanceof Uint8Array)) {
      throw FabrivalArgumentError.mustBe('bytes', 'Uint8Array');
    }

    SyncIoUtil.#checkFunctions(writeOnce, 'writeOnce', pause);

    const length   = bytes.length;
    let   offset   = 0;
    let   waitMsec = SyncIoUtil.#WAIT_INITIAL_MSEC;

    while (offset < length) {
      let count;

      try {
        count = writeOnce(bytes, offset, length - offset);
      } catch (e) {
        if (e.code !== 'EAGAIN') {
          throw e;
        }

        // A non-blocking output with no room yet.
        count = 0;
      }

      if (count > 0) {
        offset  += count;
        waitMsec = SyncIoUtil.#WAIT_INITIAL_MSEC;
      } else {
        pause(waitMsec);
        waitMsec = SyncIoUtil.#nextWait(waitMsec);
      }
    }
  }

  /**
   * Checks the function arguments of an operation.
   *
   * @param {*} operation The descriptor call.
   * @param {string} operationName The name of the descriptor call's argument.
   * @param {*} pause The pause.
   */
  static #checkFunctions(operation, operationName, pause) {
    if (typeof operation !== 'function') {
      throw FabrivalArgumentError.mustBe(operationName, 'function');
    } else if (typeof pause !== 'function') {
      throw FabrivalArgumentError.mustBe('pause', 'function');
    }
  }

  /**
   * Gets the pause that follows one of the given length, when the descriptor
   * still has nothing to give or no room to take.
   *
   * @param {number} waitMsec The pause just made, in milliseconds.
   * @returns {number} The next pause, in milliseconds.
   */
  static #nextWait(waitMsec) {
    return Math.min(waitMsec * 2, SyncIoUtil.#WAIT_MAX_MSEC);
  }

  static {
    Object.freeze(this);
  }
}
