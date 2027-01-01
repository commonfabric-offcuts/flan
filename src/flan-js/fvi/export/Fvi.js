import { StandardStreams } from '@this/cli-common';
import { FlanArgError } from '@this/error';

import { FviHost } from '#p/FviHost';

/**
 * The `fvi` command-line tool, per `docs/tools/fvi.md`, as a function
 * of its arguments and an I/O environment: {@link Fvi.run} runs it and returns
 * the exit status, doing all its I/O through the object it is given, so that
 * the same code runs under Node (`bin/fvi.js`, which supplies real file
 * descriptors and terminal facts) and in-process in the tests (which supply
 * strings). The tool itself is written in Flan, as the system program
 * `fviMain`; this is what runs it.
 *
 * Exit status: 0 on success; 1 for a parse, evaluation, or input error; 2
 * for a usage error; 141 if a write finds the reader of stdout or stderr
 * gone. Each run is an instance of the private `FviHost`.
 */
export class Fvi {
  //
  // Static members
  //

  /**
   * @type {number} How much output text, in bytes of UTF-8, to hold before
   * writing it, when nothing else calls for a write sooner. It is the same in
   * every implementation, since a program can find out at which print a write
   * fails.
   */
  static OUTPUT_BUFFER_SIZE = 65536;

  /**
   * Runs the tool.
   *
   * @param {Array<string>} args The command-line arguments, without the
   *   executable and script.
   * @param {object} io The I/O environment: `argv` (the raw arguments of the
   *   invocation as the host presents them, the program first, whose name
   *   begins the program's `argv`, and then `args`); `isTTY` (whether stdout is
   *   a terminal); `columns` (the terminal's width, or `null`); `stderrIsTTY`
   *   and `stderrColumns` (the same of stderr; both optional, for no terminal);
   *   these facts are also what the program's `stdout` and `stderr` give as
   *   `isTerminal` and `columns`; `env` (the environment variables, for color
   *   detection and `env` in its grant); `terminal` (optional: the controlling
   *   terminal, as the program's `terminal` reaches it, `{ isPresent(),
   *   queryBackground() }`, the first whether there is one and the second
   *   asking it for its background color as `{ r, g, b }` or `null`, which
   *   `fvi` itself does for colored output to a terminal, and at most once;
   *   without it, there is no terminal to ask); `write(fd, text)` (writes to
   *   stdout, `1`, or stderr, `2`, or throws an `Error` whose `code` is the
   *   host's error code if it cannot: `EPIPE` for a reader gone);
   *   `writeBytes(fd, bytes)` (optional: writes a `Uint8Array` as it is,
   *   failing as `write` does; without it, bytes a program writes to `stdout`
   *   or `stderr` go as text, and must be UTF-8); `exit(status)` (optional:
   *   ends the process at once with the status, which a write that finds the
   *   reader of stdout or stderr gone calls; without it, such a write fails as
   *   any other does, see `StandardStreams`); `closeOutput(fd)` (optional:
   *   closes stdout or stderr, throwing as `write` does, which is called for
   *   each once the run has ended); `openSource(path)`, which opens
   *   an input (`-` for stdin) as `{ read(buffer), close() }`, `read` filling
   *   the start of a `Uint8Array` and returning how many bytes it read (`0` at
   *   the end), or throws an `Error` whose message says why it could not be
   *   opened, and whose `code`, if it has one, is the host's error code, such
   *   as `ENOENT` (`close()` may throw such an `Error` too, and is called just
   *   once even so); `kindOf(path)`, which opens nothing, and gives what is at
   *   the path, `'file'`, `'directory'`, or `'other'` for anything else, or
   *   `null` for nothing, or throws as `openSource()` does if it can't be told;
   *   `subDirectory(path, followLinks)`, which gives an object with these four
   *   functions, limited to a directory as the `FileSystem` method of the name
   *   is, or throws as `kindOf()` does; and `openOutput(path, append)`, which
   *   opens a file for the results of `--write-to` (emptied first) or, with
   *   `append`, `--append-to` (its contents kept), creating it if absent, as `{
   *   write(text), writeBytes(bytes), close(), isTTY, columns }` (`writeBytes`
   *   optional, as for `io`, and both failing as `write` does; the last two as
   *   for stdout, both optional, for a file that is not a terminal), or throws
   *   an `Error` as `openSource()` does. The output is written in batches, each
   *   `write()` carrying many results, and all of it before `run()` returns or
   *   throws.
   * @returns {number} The exit status.
   */
  static run(args, io) {
    if (!Array.isArray(args) || !args.every((a) => typeof a === 'string')) {
      throw FlanArgError.mustBe('args', 'Array<string>');
    } else if ((io === null) || (typeof io !== 'object')) {
      throw FlanArgError.mustBe('io', 'object');
    } else if (!Array.isArray(io.argv)
        || !io.argv.every((a) => typeof a === 'string')) {
      throw FlanArgError.mustBe('io.argv', 'Array<string>');
    }

    const streams = new StandardStreams(io);

    const host    = new FviHost(
      [io.argv[0] ?? 'fvi', ...args], streams, Fvi.OUTPUT_BUFFER_SIZE);

    return streams.run(() => host.run(), () => host.finish());
  }

  static {
    Object.freeze(this);
  }
}
