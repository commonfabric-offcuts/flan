import { FlanError, FlanRuntimeError } from '@this/error';

import { Exit } from '#x/Exit';

/**
 * How a command-line tool writes to stdout and stderr in one run, and what a
 * write which fails means, as the manual's page on `OutputStream` states
 * ("Writes which fail"). An instance is over the host's I/O environment, whose
 * `write()` and `writeBytes()` throw an error whose `code` is the host's error
 * code when they fail (`EPIPE` for a pipe whose reader has gone away):
 *
 * * A write which finds the reader of stdout or stderr gone ends the run at
 *   once, quietly, through the host's `exit()`, with the status
 *   {@link StandardStreams.READER_GONE_STATUS}.
 * * Any other failure is the runtime error `IoFailed`, named for the
 *   stream; so is the reader's going away, where the host has no `exit()`.
 *
 * A tool holds back its output, to write it in batches ({@link #holdBack}),
 * and writes out what it holds before it writes anything else
 * ({@link #writeAfterHeld}), so that everything comes out in the order it was
 * written: {@link #io} is the host's I/O environment with its writes done that
 * way. So when a write finds a reader gone, the one thing bound for the other
 * stream and not yet written is what a write waiting on the output held back
 * is to write, where writing out the output held back is what found the
 * reader gone. Before the run ends, that is written, so that nothing sent to
 * a stream which is still there is lost.
 *
 * A message of the tool's own ({@link #writeMessage}) is written even where
 * writing out the output held back fails otherwise, which is reported after it.
 *
 * Once the program has closed `stderr` ({@link #closeStderr}), stderr is closed
 * for the tool too: what the tool would write there is dropped.
 *
 * At the end ({@link #end}), each file which couldn't be closed, and which no
 * call of the program's told it of, is reported. Then stdout and stderr are
 * closed, since a host may tell of a failed write only then.
 *
 * An instance is stateful, holding how to write out the output held back, the
 * write which waits on that, how to end a line, whether `stderr` is closed,
 * what has been written to, and the failures to report at the end.
 */
export class StandardStreams {
  /** @type {object} The host's I/O environment. */
  #io;

  /**
   * @type {object} The host's I/O environment, with its writes those of
   * {@link #writeAfterHeld} and {@link #writeBytesAfterHeld}.
   */
  #heldFirstIo;

  /**
   * @type {?() => void} Function which writes out the output held back, or
   * `null` if nothing is held back.
   */
  #flushHeld = null;

  /**
   * @type {() => void} Function which ends the line that the run's output left
   * partway through at a terminal, if it did.
   */
  #endLine = () => { /* Nothing to end. */ };

  /**
   * @type {number} The stream which the write waiting on the output held
   * back is to, while there is one (see {@link #waitingData}).
   */
  #waitingFd = 0;

  /**
   * @type {?(string|Uint8Array)} What the write waiting on the output held
   * back is to write, while it waits, or `null` if no write waits.
   */
  #waitingData = null;

  /**
   * @type {boolean} Whether the run is ending for a reader gone, so that a
   * failure in writing what the waiting write was to write does not end it
   * again.
   */
  #ending = false;

  /** @type {boolean} Whether the program has closed `stderr`. */
  #isStderrClosed = false;

  /** @type {Set<number>} The streams to which anything has been written. */
  #written = new Set();

  /**
   * @type {Array<string>} The messages of the errors which no call raised, to
   * be reported at the end, in order.
   */
  #unhandled = [];

  /**
   * Constructs an instance.
   *
   * @param {object} io The host's I/O environment: `write(fd, text)`;
   *   `writeBytes(fd, bytes)` (optional); `exit(status)` (optional),
   *   which ends the process at once with the status; and `closeOutput(fd)`
   *   (optional), which closes the stream, throwing as `write()` does.
   */
  constructor(io) {
    this.#io          = io;
    this.#heldFirstIo = Object.freeze({
      ...io,
      write: (/** @type {number} */ fd, /** @type {string} */ text) =>
        this.writeAfterHeld(fd, text),
      writeBytes: (typeof io.writeBytes === 'function')
        ? (/** @type {number} */ fd, /** @type {Uint8Array} */ bytes) =>
          this.writeBytesAfterHeld(fd, bytes)
        : undefined,
      writeMessage: this.writeMessage.bind(this)
    });
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {object} The host's I/O environment, with its `write()` and
   * `writeBytes()` (if it has one) those of {@link #writeAfterHeld} and
   * {@link #writeBytesAfterHeld}, and with {@link #writeMessage}: the I/O
   * environment the tool's run does its I/O through.
   */
  get io() {
    return this.#heldFirstIo;
  }

  /** @returns {boolean} Whether the program has closed `stderr`. */
  get isStderrClosed() {
    return this.#isStderrClosed;
  }

  /**
   * Notes that the program has closed `stderr`: from then on, a write to
   * stderr writes nothing, and does not fail.
   */
  closeStderr() {
    this.#isStderrClosed = true;
  }

  /**
   * Ends the process's output, once all else is done: reports the errors which
   * no call raised ({@link #noteUnhandled}), each on a line of its own on
   * stderr, and then closes stdout and stderr. What cannot be written of that
   * is left unwritten. Nothing is to be written after this.
   *
   * If stdout can't be closed, that is reported too. If stderr can't, there is
   * nowhere to. It is no failure if a stream was never open, and nothing was
   * written to it.
   *
   * @param {number} status The exit status so far.
   * @returns {number} The exit status: `1` if there was such an error, or a
   *   stream couldn't be closed, and otherwise `status`.
   */
  end(status) {
    const messages = this.#unhandled.splice(0);

    // These come first, since stdout may have a line to end before them.
    for (const message of messages) {
      this.#tryToReport(() => this.writeMessage(`${message}\n`));
    }

    const ofStdout = this.#closeElseFailure(1);

    if (ofStdout !== null) {
      this.#tryToReport(() => this.write(2, `${ofStdout.catalogMessage}\n`));
    }

    const ofStderr = this.#closeElseFailure(2);

    return ((messages.length === 0) && (ofStdout === null)
        && (ofStderr === null))
      ? status
      : StandardStreams.CLOSE_FAILED_STATUS;
  }

  /**
   * Gets the exit status of a run which ended by throwing: an {@link Exit}'s
   * status; or for a write which failed and which no message has reported
   * (one in writing a message, or in writing out what was held back at the
   * end), `1`, once it is reported on stderr, as a runtime error with no
   * location. What cannot be written of that report is left unwritten.
   *
   * @param {*} error What was thrown.
   * @returns {number} The status.
   * @throws {*} The error, if it is neither.
   */
  endingStatusOf(error) {
    if (error instanceof Exit) {
      return error.status;
    } else if (!StandardStreams.#isWriteFailure(error)) {
      throw error;
    }

    this.#tryToReport(() => this.write(2,
      `${/** @type {FlanRuntimeError} */ (error).catalogMessage}\n`));

    return StandardStreams.WRITE_FAILED_STATUS;
  }

  /**
   * Notes the messages of errors which no call of the program's raised, such as
   * failures to close files, for {@link #end} to report.
   *
   * @param {ReadonlyArray<string>} messages The messages, in order.
   */
  noteUnhandled(messages) {
    this.#unhandled.push(...messages);
  }

  /**
   * Notes how to end a line which the run's output leaves partway through at a
   * terminal, so that a message of the tool's own starts on a line of its own
   * ({@link #writeMessage}).
   *
   * @param {() => void} endLine Function which ends the line, if there is one
   *   to end.
   */
  endLineBy(endLine) {
    this.#endLine = endLine;
  }

  /**
   * Notes the output which the tool holds back, to write it in batches, so
   * that it is written out before anything else is ({@link #writeAfterHeld}).
   * There is at most one at a time.
   *
   * @param {() => void} flush Function which writes the output held back
   *   out: to stdout, through {@link #write}, or to a file.
   */
  holdBack(flush) {
    this.#flushHeld = flush;
  }

  /**
   * Does a run, and ends it: calls `body`, which does the run, returning its
   * exit status or throwing {@link Exit} with it; and then, however it ended,
   * `finish`, which writes out what is held back and does whatever else ends
   * the run. The status is as {@link #endingStatusOf} gives it, for a run
   * which ended by throwing, the throw of `finish` included. Last, {@link #end}
   * ends the output, and may change the status.
   *
   * @param {() => number} body Function which does the run.
   * @param {() => void} finish Function which ends it.
   * @returns {number} The exit status.
   */
  run(body, finish) {
    let status;

    try {
      try {
        status = body();
      } finally {
        finish();
      }
    } catch (e) {
      status = this.endingStatusOf(e);
    }

    return this.end(status);
  }

  /**
   * Writes text to stdout or stderr, as it is: the output held back, if it
   * goes to that stream, is written out through this.
   *
   * @param {number} fd The stream: `1` for stdout, `2` for stderr.
   * @param {string} text The text.
   * @throws {FlanRuntimeError} Thrown if the write fails, other than for a
   *   reader gone which ends the run.
   */
  write(fd, text) {
    if ((fd === 2) && this.#isStderrClosed) {
      return;
    }

    this.#noteWritten(fd, text);

    try {
      this.#io.write(fd, text);
    } catch (e) {
      throw this.#failureOf(fd, e);
    }
  }

  /**
   * Writes text to stdout or stderr after writing out the output held back,
   * so that it comes after what was written before it. If the output held
   * back finds the reader of its stream gone, the text is still written, to
   * a stream which is still there, before the run ends.
   *
   * @param {number} fd The stream: `1` for stdout, `2` for stderr.
   * @param {string} text The text.
   * @throws {FlanRuntimeError} Thrown if a write fails, as for
   *   {@link #write}.
   */
  writeAfterHeld(fd, text) {
    this.#flushHeldBefore(fd, text);
    this.write(fd, text);
  }

  /**
   * Writes bytes to stdout or stderr, as they are, as {@link #write} writes
   * text. The host must have a `writeBytes()`.
   *
   * @param {number} fd The stream: `1` for stdout, `2` for stderr.
   * @param {Uint8Array} bytes The bytes.
   * @throws {FlanRuntimeError} Thrown if the write fails, as for
   *   {@link #write}.
   */
  writeBytes(fd, bytes) {
    if ((fd === 2) && this.#isStderrClosed) {
      return;
    }

    this.#noteWritten(fd, bytes);

    try {
      this.#io.writeBytes(fd, bytes);
    } catch (e) {
      throw this.#failureOf(fd, e);
    }
  }

  /**
   * Writes bytes to stdout or stderr, as they are, after writing out the
   * output held back, as {@link #writeAfterHeld} writes text. The host must
   * have a `writeBytes()`.
   *
   * @param {number} fd The stream: `1` for stdout, `2` for stderr.
   * @param {Uint8Array} bytes The bytes.
   * @throws {FlanRuntimeError} Thrown if a write fails, as for
   *   {@link #write}.
   */
  writeBytesAfterHeld(fd, bytes) {
    this.#flushHeldBefore(fd, bytes);
    this.writeBytes(fd, bytes);
  }

  /**
   * Writes a message of the tool's own to stderr, such as that of the error
   * which ends the run, after writing out the output held back, and ending the
   * line which that left partway through at a terminal, if it did. If that
   * fails, other than for a reader gone, the message is still written, and then
   * the failure is thrown, for {@link #endingStatusOf} to report after the
   * message.
   *
   * @param {string} text The message, with a newline at its end.
   * @throws {FlanRuntimeError} Thrown if a write fails, as for {@link #write}.
   */
  writeMessage(text) {
    /** @type {?FlanRuntimeError} */
    let failure = null;

    const attempt = (/** @type {() => void} */ work) => {
      try {
        work();
      } catch (e) {
        if (!StandardStreams.#isWriteFailure(e)) {
          throw e;
        }

        failure ??= /** @type {FlanRuntimeError} */ (e);
      }
    };

    attempt(() => this.#flushHeldBefore(2, text));
    attempt(() => {
      // Where the line is one of stdout's, its end is held back too.
      this.#endLine();
      this.#flushHeldBefore(2, text);
    });
    this.write(2, text);

    if (failure !== null) {
      throw failure;
    }
  }

  /**
   * Closes stdout or stderr, if the host can.
   *
   * @param {number} fd The stream: `1` for stdout, `2` for stderr.
   * @returns {?FlanRuntimeError} The failure, or `null` if there is none.
   */
  #closeElseFailure(fd) {
    try {
      this.#io.closeOutput?.(fd);
      return null;
    } catch (e) {
      if ((/** @type {*} */ (e)?.code === StandardStreams.#NOT_OPEN_CODE)
          && !this.#written.has(fd)) {
        return null;
      }

      const failure = this.#failureOf(fd, e, 'close');

      if (!(failure instanceof FlanRuntimeError)) {
        throw failure;
      }

      return failure;
    }
  }

  /**
   * Ends the run, a write having found the reader of a stream gone: writes
   * what the write waiting on the output held back is to write, if one is
   * and its stream is still there, as far as it can, and then exits, with
   * {@link StandardStreams.READER_GONE_STATUS}.
   *
   * @param {number} goneFd The stream whose reader is gone.
   */
  #endForReaderGone(goneFd) {
    const fd   = this.#waitingFd;
    const data = this.#waitingData;

    this.#ending      = true;
    this.#waitingData = null;

    if ((data !== null) && (fd !== goneFd)) {
      try {
        if (typeof data === 'string') {
          this.write(fd, data);
        } else {
          this.writeBytes(fd, data);
        }
      } catch {
        // The run is ending, and what cannot be written stays unwritten.
      }
    }

    this.#io.exit(StandardStreams.READER_GONE_STATUS);
  }

  /**
   * Gets the error a write to stdout or stderr which failed is reported as, or
   * a close of it, having ended the run if it found the reader gone and the
   * host can exit.
   *
   * @param {number} fd The stream: `1` for stdout, `2` for stderr.
   * @param {*} error What the host threw.
   * @param {string} [operation] What failed.
   * @returns {*} What to throw: the error as it is, if it is a `FlanError`
   *   or the engine's own; and otherwise `IoFailed`.
   */
  #failureOf(fd, error, operation = 'write') {
    if (!(error instanceof FlanError)
        && (error?.code === StandardStreams.#READER_GONE_CODE)
        && !this.#ending && (typeof this.#io.exit === 'function')) {
      this.#endForReaderGone(fd);
    }

    return FlanRuntimeError.ioFailureOf(
      operation, error, { objectName: (fd === 1) ? 'stdout' : 'stderr' });
  }

  /**
   * Writes out the output held back, if there is any, before a write of
   * something else, which waits on it meanwhile.
   *
   * @param {number} fd The stream the waiting write is to.
   * @param {string|Uint8Array} data What it is to write.
   */
  #flushHeldBefore(fd, data) {
    const flushHeld = this.#flushHeld;

    if (flushHeld === null) {
      return;
    }

    this.#waitingFd   = fd;
    this.#waitingData = data;

    try {
      flushHeld();
    } finally {
      this.#waitingData = null;
    }
  }

  /**
   * Notes what is written to stdout or stderr.
   *
   * @param {number} fd The stream: `1` for stdout, `2` for stderr.
   * @param {string|Uint8Array} data What is written.
   */
  #noteWritten(fd, data) {
    if (data.length !== 0) {
      this.#written.add(fd);
    }
  }

  /**
   * Writes a message, leaving unwritten what can't be written of it.
   *
   * @param {() => void} write Function which writes it.
   */
  #tryToReport(write) {
    try {
      write();
    } catch (e) {
      if (!StandardStreams.#isWriteFailure(e)) {
        throw e;
      }
    }
  }

  //
  // Static members
  //

  /**
   * @type {number} The exit status of a run in which something couldn't be
   * closed, which no call of the program's told it of.
   */
  static CLOSE_FAILED_STATUS = 1;

  /**
   * @type {number} The exit status of a run which a write ended by finding
   * the reader of stdout or stderr gone: `141`, which a shell such as Bash
   * gives for a tool killed by `SIGPIPE` (`128` and the signal's number, `13`).
   */
  static READER_GONE_STATUS = 141;

  /**
   * @type {number} The exit status of a run which a failed write ended, which
   * no message could report.
   */
  static WRITE_FAILED_STATUS = 1;

  /** @type {string} The host's error code for a stream which isn't open. */
  static #NOT_OPEN_CODE = 'EBADF';

  /**
   * @type {string} The host's error code for a write to a pipe whose reader
   * has gone away.
   */
  static #READER_GONE_CODE = 'EPIPE';

  /**
   * Indicates whether a thrown value is a write which failed.
   *
   * @param {*} thrown What was thrown.
   * @returns {boolean} `true` if it is the runtime error `IoFailed` of a write.
   */
  static #isWriteFailure(thrown) {
    return (thrown instanceof FlanRuntimeError)
      && (thrown.problem?.name === 'IoFailed')
      && (/** @type {*} */ (thrown.problem.facts).operation === 'write');
  }

  static {
    Object.freeze(this);
  }
}
