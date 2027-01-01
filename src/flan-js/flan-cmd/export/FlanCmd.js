import { StandardStreams } from '@this/cli-common';
import { FlanArgError } from '@this/error';

import { FlanRunner } from '#p/FlanRunner';

/**
 * The `flan` command-line tool, per `docs/tools/flan.md`:
 * `flan [<option> ...] [--] <program-path> [<arg> ...]` reads a Flan program
 * and runs it with the arguments as `args` (granted); `--eval` takes the
 * program text in place of the path; `--debug-ast` writes the program's AST
 * instead of running it. The tool runs against an I/O environment it is given,
 * as `Fvi` does, so that the conformance tests run it in-process.
 *
 * Exit status: 0 on success; 1 if the program cannot be read or parsed, binds
 * no variable it uses, or fails at run time; 2 for a usage error; 141 if a
 * write finds the reader of stdout or stderr gone.
 */
export class FlanCmd {
  // @defaultConstructor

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
   * Checks whether a terminal invocation should start an interactive session
   * (no program argument, not `--eval` or `--debug-ast`), parsing `--tty`
   * along the way. Returns `{ interactive: true, tty, exitStatus: null }` to
   * start a session, `{ interactive: false, tty: null, exitStatus: number }`
   * if `--help`, `--version`, or a usage error already finished the command,
   * or `{ interactive: false, tty: null, exitStatus: null }` to proceed with
   * {@link #run}.
   *
   * @param {Array<string>} args The command-line arguments.
   * @param {object} io The I/O environment.
   * @returns {{ interactive: boolean,
   *   tty: ?import('@this/cli-common').TtyOptions,
   *   exitStatus: ?number }} The decision.
   */
  static parseReplOptions(args, io) {
    if (!Array.isArray(args) || !args.every((a) => typeof a === 'string')) {
      throw FlanArgError.mustBe('args', 'Array<string>');
    } else if ((io === null) || (typeof io !== 'object')) {
      throw FlanArgError.mustBe('io', 'object');
    }

    const streams = new StandardStreams(io);

    try {
      const { interactive, tty } =
        FlanRunner.parseInteractive(args, streams.io);

      return { interactive, tty, exitStatus: null };
    } catch (e) {
      return {
        interactive: false,
        tty:         null,
        exitStatus:  streams.end(streams.endingStatusOf(e))
      };
    }
  }

  /**
   * Runs the tool.
   *
   * @param {Array<string>} args The command-line arguments, without the
   *   executable and script.
   * @param {object} io The I/O environment: `version` (string, for
   *   `--version`); `argv` (the raw arguments of the invocation as the host
   *   presents them, the program first and then `args`, for
   *   `argv` in its grant); `isTTY` (whether stdout is a terminal); `columns`
   *   (the terminal's width, or `null`); `stderrIsTTY` and `stderrColumns`
   *   (the same of stderr; both optional, for no terminal); `stdinIsTTY`
   *   (optional: whether stdin is a terminal); these facts are also what
   *   the program's streams' `isTerminal` and `columns` give; `env` (the
   *   environment variables, for color detection and `env` in its grant);
   *   `queryBackground()` (asks the terminal for its background color,
   *   returning `{ r, g, b }` or `null`; called at most once, and only for
   *   colored output to a terminal); `terminal` (optional: the
   *   controlling terminal, as the program's `terminal` reaches it, `{
   *   isPresent(), queryBackground() }`, the first whether there is one and
   *   the second asking it for its background color as `{ r, g, b }` or
   *   `null`; without it, `terminal` answers as "no terminal");
   *   `write(fd, text)` (writes to stdout, `1`, or stderr, `2`, or throws
   *   an `Error` whose `code` is the host's error code if it cannot:
   *   `EPIPE` for a reader gone); `writeBytes(fd, bytes)` (optional: writes
   *   a `Uint8Array` as it is, failing as `write` does; without it, bytes a
   *   program writes to `stdout` or `stderr` go as text, and must be UTF-8);
   *   `exit(status)` (optional: ends the process at once with the status,
   *   which a write that finds the reader of stdout or stderr gone calls;
   *   without it, such a write fails as any other does, see
   *   `StandardStreams`); `closeOutput(fd)` (optional: closes stdout or
   *   stderr, throwing as `write` does, which is called for each once the run
   *   has ended); `openSource(path)`, which
   *   opens a file (`-` for stdin) as `{ read(buffer), close() }`, `read`
   *   filling the start of a `Uint8Array` and returning how many bytes it
   *   read (`0` at the end), or throws an `Error` whose message says why it
   *   could not be opened (and whose `code`, if it has one, is the host's
   *   error code, such as `ENOENT`; `close()` may throw such an `Error` too,
   *   and is called just once even so); `kindOf(path)`, which opens nothing,
   *   and gives what is at the path, `'file'`, `'directory'`, or `'other'` for
   *   anything else, or `null` for nothing, or throws as `openSource` does if
   *   it can't be told; and `openOutput(path, append)` (optional), which opens
   *   a file to write, emptied first or appended to, as `{ write(text),
   *   writeBytes(bytes), close() }` (whose writes fail as `write` does, and
   *   whose `close()` may throw, as that of `openSource` may), or
   *   throws as `openSource` does. With `openOutput`, the program has
   *   `fileSystem`, which reaches files with these three and with
   *   `subDirectory(path, followLinks)`, which gives an object with the same
   *   four functions, limited to a directory as the `FileSystem` method of the
   *   name is, or throws as `kindOf` does; without it, it has none.
   *   The output is written in batches: what is held is written before each
   *   read of stdin or of a file, and all of it before `run()` returns or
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

    return FlanRunner.run(args, io, FlanCmd.OUTPUT_BUFFER_SIZE);
  }

  static {
    Object.freeze(this);
  }
}
