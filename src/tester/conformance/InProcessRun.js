import { PlainPath } from './PlainPath.js';

/**
 * Collects what a run writes, as the CLI would send it on.
 */
class Output {
  /** @type {Array<string>} The stdout pieces. */
  #stdout = [];

  /** @type {Array<string>} The stderr pieces. */
  #stderr = [];

  /** @returns {string} All of stdout. */
  get stdout() {
    return this.#stdout.join('');
  }

  /** @returns {string} All of stderr. */
  get stderr() {
    return this.#stderr.join('');
  }

  /**
   * Writes a piece.
   *
   * @param {number} fd `1` or `2`.
   * @param {string} text The text.
   */
  write(fd, text) {
    ((fd === 1) ? this.#stdout : this.#stderr).push(text);
  }
}

/**
 * Makes the error a host gives for a file it cannot open, as Node's has a
 * `code` and the tools report it by.
 *
 * @param {string} code The host's error code, such as `ENOENT`.
 * @returns {Error} The error.
 */
function openFailure(code) {
  return Object.assign(new Error(`Cannot open file: ${code}.`), { code });
}

/**
 * Checks that a path is one which a host can be asked for: it has no NUL.
 *
 * @param {string} path The path.
 * @throws {Error} Thrown if it has one.
 */
function checkPath(path) {
  if (path.includes('\0')) {
    throw openFailure('EINVAL');
  }
}

/**
 * Makes an input over bytes, as `Fvi.run()` opens one.
 *
 * @param {Uint8Array} bytes The bytes.
 * @returns {{ read: Function, close: Function }} The input.
 */
function inputOver(bytes) {
  let at = 0;

  return {
    read: (buffer) => {
      const count = Math.min(buffer.length, bytes.length - at);
      buffer.set(bytes.subarray(at, at + count));
      at += count;
      return count;
    },
    close: () => null
  };
}

/**
 * Makes an output to a file which is held in memory, as `Fvi.run()` opens one.
 *
 * @param {Map<string, Uint8Array>} written The files written so far, by name.
 * @param {string} name The file's name.
 * @param {Uint8Array} start What the file holds to begin with.
 * @returns {object} The output, which changes `written` as it is written to.
 */
function outputTo(written, name, start) {
  const encoder    = new TextEncoder();
  const writeBytes = (bytes) => {
    const before = written.get(name) ?? new Uint8Array(0);
    const joined = new Uint8Array(before.length + bytes.length);

    joined.set(before, 0);
    joined.set(bytes, before.length);
    written.set(name, joined);
  };

  written.set(name, start);

  return {
    write:   (text) => writeBytes(encoder.encode(text)),
    writeBytes,
    close:   () => null,
    isTTY:   false,
    columns: null
  };
}

/**
 * Runner of conformance commands in-process, through the library's `Fvi.run()`
 * (and `FlanCmd.run()`, for a `flan` command), as `conformance/README.md`
 * ("The in-process run") describes: a command line `CommandLine` recognizes,
 * with a case's files (its file sections and any others in its case directory)
 * as its inputs, the files it writes held in memory until it ends, and
 * `| quote` as a second run. Built over the library (whichever copy the caller
 * has), like `QuotedOutput`, so that this tooling does not import the library
 * itself.
 */
export class InProcessRun {
  //
  // Static members
  //

  /**
   * Makes a runner over the given library pieces.
   *
   * @param {{ Fvi: object, FlanCmd?: object, Utf8: object }} library The
   *   library's `Fvi`, `FlanCmd` (optional: without it, a `flan` command
   *   cannot be run), and `Utf8` classes.
   * @returns {{ runCommand: Function }} `runCommand(file, command, before)`
   *   runs a recognized command (a `CommandLine`) of a `CaseFile`, with the
   *   arguments `before` (an array, empty when absent) put ahead of the
   *   command's own, and returns `{ status, stdout, stderr }`, as the shell
   *   would report them under `set -o pipefail`.
   */
  static forLibrary(library) {
    const { Fvi, FlanCmd = null, Utf8 } = library;

    const runTool = (tool, file, written, args, stdin, env) => {
      const output = new Output();
      const run    = (tool === 'flan') ? FlanCmd : Fvi;

      if (run === null) {
        throw new Error('No `FlanCmd` to run a `flan` command.');
      }

      const status = run.run(args, {
        version:         'test',
        argv:            [tool, ...args],
        isTTY:           false,
        columns:         null,
        env:             Object.fromEntries(env),
        queryBackground: () => null,
        write:           (fd, text) => output.write(fd, text),
        openSource:      (path) => {
          if (path === '-') {
            return inputOver(stdin);
          }
          checkPath(path);
          const name  = PlainPath.of(path);
          const bytes = written.get(name) ?? file.fileNamed(name)?.bytes;
          if (!bytes) {
            throw openFailure('ENOENT');
          }
          return inputOver(bytes);
        },
        checkSource: (path) => {
          const name = PlainPath.of(path);

          checkPath(path);
          if (!written.has(name) && !file.fileNamed(name)) {
            throw openFailure('ENOENT');
          }
        },
        // The one directory here is the current one, which has the case's files
        // and those written so far.
        openOutput: (path, append) => {
          checkPath(path);
          if (path === '.') {
            throw openFailure('EISDIR');
          } else if ((path === '') || path.includes('/')) {
            throw openFailure('ENOENT');
          }
          const start = append
            ? written.get(path) ?? file.fileNamed(path)?.bytes
            : null;
          return outputTo(written, path, start ?? new Uint8Array(0));
        }
      });

      return { status, stdout: output.stdout, stderr: output.stderr };
    };

    const runCommand = (file, command, before = []) => {
      const stdin   = (command.stdinFile === null)
        ? new Uint8Array(0)
        : file.fileNamed(command.stdinFile)?.bytes ?? new Uint8Array(0);
      const written = new Map();
      const first   = runTool(command.tool, file, written,
        [...before, ...command.args], stdin, command.env);

      if (!command.quoted) {
        return first;
      }

      const second = runTool('fvi', file, written,
        ['--read-format=string:whole-file', 'it'],
        Utf8.encode(first.stdout), command.env);

      return {
        status: (first.status !== 0) ? first.status : second.status,
        stdout: second.stdout,
        stderr: first.stderr + second.stderr
      };
    };

    return Object.freeze({ runCommand });
  }

  static {
    Object.freeze(this);
  }
}
