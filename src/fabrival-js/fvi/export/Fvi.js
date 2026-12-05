import { Exit } from '@this/cli-common';
import { FabrivalArgError } from '@this/fabrival';

import { FviRunner } from '#p/FviRunner';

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
   *   (the terminal's width, or `null`); `stderrIsTTY` and `stderrColumns`
   *   (the same of stderr; both optional, for no terminal); these facts
   *   are also what the program's `stdout` and `stderr` give as
   *   `isTerminal` and `columns`; `env` (the
   *   environment variables, for color detection and `globals.env`);
   *   `queryBackground()` (asks the terminal for its background color,
   *   returning `{ r, g, b }` or `null`; called at most once, and only for
   *   colored output to a terminal); `terminal` (optional: the
   *   controlling terminal, as the program's `terminal` reaches it, `{
   *   isPresent(), queryBackground() }`, the first whether there is one and
   *   the second asking it for its background color as `{ r, g, b }` or
   *   `null`; without it, `terminal` answers as "no terminal"); `write(fd,
   *   text)` (writes to stdout, `1`, or stderr, `2`); `writeBytes(fd,
   *   bytes)` (optional: writes a `Uint8Array` as it is; without it, bytes
   *   a program writes to `stdout` or `stderr` go as text, and must be
   *   UTF-8); `openSource(path)`,
   *   which opens an input (`-` for stdin) as `{ read(buffer), close() }`,
   *   `read` filling the start of a `Uint8Array` and returning how many bytes
   *   it read (`0` at the end), or throws an `Error` whose message says why it
   *   could not be opened; and `openOutput(path, append)`, which opens a file
   *   for the results of `--write-to` (emptied first) or, with `append`,
   *   `--append-to` (its contents kept), creating it if absent, as `{
   *   write(text), writeBytes(bytes), close(), isTTY, columns,
   *   queryBackground() }` (`writeBytes` optional, as for `io`; the last
   *   three as for stdout, `queryBackground()` asking that terminal; all
   *   three optional, for a file that is no terminal), or throws an `Error`
   *   as `openSource()` does. The output is written in batches, each
   *   `write()` carrying many results, and all of it before `run()` returns
   *   or throws.
   * @returns {number} The exit status.
   */
  static run(args, io) {
    if (!Array.isArray(args) || !args.every((a) => typeof a === 'string')) {
      throw FabrivalArgError.mustBe('args', 'Array<string>');
    } else if ((io === null) || (typeof io !== 'object')) {
      throw FabrivalArgError.mustBe('io', 'object');
    } else if (!Array.isArray(io.argv)
        || !io.argv.every((a) => typeof a === 'string')) {
      throw FabrivalArgError.mustBe('io.argv', 'Array<string>');
    }

    let runner = null;

    try {
      runner = FviRunner.fromArgs(args, io, Fvi.OUTPUT_BUFFER_SIZE);
      return runner.run();
    } catch (e) {
      if (e instanceof Exit) {
        return e.status;
      }
      throw e;
    } finally {
      runner?.finish();
    }
  }

  static {
    Object.freeze(this);
  }
}
