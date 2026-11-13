import { FabrivalArgumentError } from '@this/fabrival';

import { Exit } from '#p/Exit';
import { FviRunner } from '#p/FviRunner';
import { OutputBuffer } from '#p/OutputBuffer';

/**
 * The `fvi` command-line tool, per `docs/manual/fvi/README.md`, as a function
 * of its arguments and an I/O environment: {@link Fvi.run} parses the
 * arguments, reads the sources, evaluates, writes, and returns the exit status,
 * doing all its I/O through the object it is given, so that the same code runs
 * under Node (`bin/fvi.js`, which supplies real file descriptors and terminal
 * facts) and in-process in the tests (which supply strings). This is the one
 * implementation of the tool's option semantics.
 *
 * Exit status: 0 on success; 1 for a parse, evaluation, or input error; 2
 * for a usage error. Each run is an instance of the private `FviRunner`.
 */
export class Fvi {
  //
  // Static members
  //

  /**
   * @type {number} How much output text, in UTF-16 code units, to hold
   * before writing it, when nothing else calls for a write sooner.
   */
  static OUTPUT_BUFFER_SIZE = 65536;

  /**
   * Runs the tool.
   *
   * @param {Array<string>} args The command-line arguments, without the
   *   executable and script.
   * @param {object} io The I/O environment: `version` (string, for
   *   `--version`); `argv` (the raw arguments of the invocation as the host
   *   presents them, the program first and then `args`, for
   *   `globals.argv`); `isTTY` (whether stdout is a terminal); `columns`
   *   (the terminal's width, or `null`); `env` (the environment variables,
   *   for color detection and `globals.env`); `queryBackground()` (asks the
   *   terminal for its background color, returning `{ r, g, b }` or `null`;
   *   called only when
   *   stdout is a terminal); `write(fd, text)` (writes to stdout, `1`, or
   *   stderr, `2`); and `openSource(path)`, which opens an input (`-` for
   *   stdin) as `{ read(buffer), close() }`, `read` filling the start of a
   *   `Uint8Array` and returning how many bytes it read (`0` at the end), or
   *   throws an `Error` whose message says why it could not be opened.
   *   Stdout is written in batches, each `write()` carrying many results
   *   (see {@link #bufferedIo}), and all of it before `run()` returns or
   *   throws.
   * @returns {number} The exit status.
   */
  static run(args, io) {
    if (!Array.isArray(args) || !args.every((a) => typeof a === 'string')) {
      throw FabrivalArgumentError.mustBe('args', 'Array<string>');
    } else if ((io === null) || (typeof io !== 'object')) {
      throw FabrivalArgumentError.mustBe('io', 'object');
    } else if (!Array.isArray(io.argv)
        || !io.argv.every((a) => typeof a === 'string')) {
      throw FabrivalArgumentError.mustBe('io.argv', 'Array<string>');
    }

    const output = new OutputBuffer(
      (text) => io.write(1, text), Fvi.OUTPUT_BUFFER_SIZE);

    try {
      return FviRunner.fromArgs(args, Fvi.#bufferedIo(io, output)).run();
    } catch (e) {
      if (e instanceof Exit) {
        return e.status;
      }
      throw e;
    } finally {
      output.flush();
    }
  }

  /**
   * Makes the I/O environment that a run does its I/O through: the given one,
   * with stdout held in an {@link OutputBuffer} and written in batches. We
   * flush the held output before each read of an input, so that whoever
   * reads the output sees the results of all the input read so far, whether
   * or not more is on its way; and before writing anything to stderr, so
   * that the results before an error message come before it. ({@link Fvi.run}
   * flushes it at the end, however the run ends.)
   *
   * @param {object} io The I/O environment.
   * @param {OutputBuffer} output The buffer for stdout.
   * @returns {object} The buffered I/O environment.
   */
  static #bufferedIo(io, output) {
    const write = (fd, text) => {
      if (fd === 1) {
        output.write(text);
      } else {
        output.flush();
        io.write(fd, text);
      }
    };

    const openSource = (path) => {
      const input = io.openSource(path);

      return Object.freeze({
        read: (buffer) => {
          output.flush();
          return input.read(buffer);
        },
        close: () => input.close()
      });
    };

    return Object.freeze({ ...io, write, openSource });
  }

  static {
    Object.freeze(this);
  }
}
