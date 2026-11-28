#!/usr/bin/env node
/**
 * The `fvi` CLI, per `docs/manual/fvi/README.md`: the Node-facing layer only.
 * The tool itself is `Fvi.run()`; this file supplies it with the real stdout,
 * stderr, files, terminal facts, and version, and exits with its status.
 *
 * `process` is the global here, never an import of `node:process`: importing
 * it reads every property, `stdin`, `stdout`, and `stderr` included, and the
 * first read of each of those makes a Node stream of its descriptor, which
 * puts a pipe in non-blocking mode. This file reads and writes the
 * descriptors itself, and a blocking stdin delivers input as soon as it
 * arrives, where a non-blocking one is polled, with pauses between tries (see
 * `SyncIoUtil`). The one stream made of a standard descriptor is stdout's when
 * it is a terminal, for its column count (see `main()`); an output file that
 * is a terminal gets one too, for the same reason (see `openOutput()`).
 */

import { closeSync, fstatSync, openSync, readFileSync, readSync, writeSync } from 'node:fs';
import { WriteStream, isatty } from 'node:tty';

import { SyncIoUtil, TerminalQuery } from '@this/cli-common';
import { Fabrival } from '@this/fabrival';

import { Fvi } from '#x/Fvi';

/**
 * @type {Int32Array} A cell to wait on, for pausing when a non-blocking input
 * has nothing to read yet or a non-blocking output has no room yet.
 */
const WAIT_CELL = new Int32Array(new SharedArrayBuffer(4));

/**
 * @type {Uint8Array} Input for stdin to deliver before reading from its
 * descriptor: what the terminal background query read from the terminal on
 * stdin's behalf, when stdin is that terminal. The query reads the
 * terminal's input queue to get the replies, and with them any input the
 * user had already typed or pasted; see {@link TerminalQuery}. Consumed from
 * the front as stdin is read.
 */
let stdinPending = new Uint8Array(0);

/** @type {TextEncoder} The encoder for {@link write}. */
const ENCODER = new TextEncoder();

/**
 * @type {Uint8Array} Where {@link write} encodes text: big enough for a whole
 * batch of output (three bytes per UTF-16 code unit at most), and reused, so
 * that writing allocates nothing per write; {@link write} encodes and writes
 * longer text a part at a time.
 */
const WRITE_BUFFER = new Uint8Array(Fvi.OUTPUT_BUFFER_SIZE * 3);

/**
 * Writes text to stdout, stderr, or an output file, synchronously, all of it:
 * when the descriptor is a non-blocking pipe (as the process that made the pipe
 * can leave it), a single write takes only what the pipe has room for, so this
 * writes until every byte is taken, pausing while the pipe is full. If the
 * reader has gone away (`EPIPE`, as with `fvi ... | head`), exits quietly.
 *
 * @param {number} fd The file descriptor: `1`, `2`, or one that
 *   {@link openOutput} opened.
 * @param {string} text The text.
 */
function write(fd, text) {
  const writeOnce = (bytes, offset, length) =>
    writeSync(fd, bytes, offset, length);

  try {
    // `encodeInto()` encodes as much as fits, never half of a surrogate
    // pair, and returns how much of the text that was.
    for (let rest = text; rest !== '';) {
      const { read, written } = ENCODER.encodeInto(rest, WRITE_BUFFER);

      SyncIoUtil.writeAll(WRITE_BUFFER.subarray(0, written), writeOnce, pause);
      rest = rest.slice(read);
    }
  } catch (e) {
    if (e.code === 'EPIPE') {
      process.exit(0);
    }
    throw e;
  }
}

/**
 * Pauses this thread, for waiting on a non-blocking descriptor.
 *
 * @param {number} msec How long, in milliseconds.
 */
function pause(msec) {
  Atomics.wait(WAIT_CELL, 0, 0, msec);
}

/**
 * Opens an input for reading in chunks: a file, or stdin for `-`.
 *
 * A path that opens stdin's terminal by another name (`/dev/stdin`,
 * `/dev/fd/0`, or the terminal's own device path) is read as stdin is, with
 * {@link stdinPending} first: the pending input came from that terminal's
 * input queue, which is the same queue whatever descriptor reads it, so it
 * belongs at the front of what this input delivers.
 *
 * @param {string} path The path.
 * @returns {{ read: Function, close: Function }} The open input.
 * @throws {Error} Thrown if the file cannot be opened.
 */
function openSource(path) {
  let fd;

  try {
    fd = (path === '-') ? 0 : openSync(path, 'r');
  } catch {
    throw new Error('Cannot open file.');
  }

  const asStdin = (fd === 0) || isStdinTerminal(fd);

  return {
    read:  (buffer) => asStdin ? readStdin(fd, buffer) : readSome(fd, buffer),
    close: () => {
      if (fd !== 0) {
        closeSync(fd);
      }
    }
  };
}

/**
 * Opens a file for the results, for `--write-to` (emptied first) or, with
 * `append`, `--append-to` (its contents kept), creating it if absent; and
 * finds out whether it is a terminal and, if so, its column count, by way of
 * a terminal stream (which leaves its descriptor blocking, as stdout's does).
 *
 * @param {string} path The path.
 * @param {boolean} append Whether to append.
 * @returns {{ write: Function, close: Function, isTTY: boolean,
 *   columns: ?number, queryBackground: Function }} The open output.
 * @throws {Error} Thrown if the file cannot be opened.
 */
function openOutput(path, append) {
  let fd;

  try {
    fd = openSync(path, append ? 'a' : 'w');
  } catch {
    throw new Error('Cannot open file.');
  }

  const stream = isatty(fd) ? new WriteStream(fd) : null;

  return {
    write:           (text) => write(fd, text),
    close:           () => closeSync(fd),
    isTTY:           stream !== null,
    columns:         stream?.columns ?? null,
    queryBackground: () => queryBackground(fd)
  };
}

/**
 * Tells whether a descriptor is the same terminal as stdin, by the device
 * number (`rdev`) that identifies a terminal however it was opened.
 *
 * This does not recognize `/dev/tty`: a descriptor opened on it describes (to
 * `fstat()`) the `/dev/tty` node itself, not the terminal behind it (see
 * {@link TerminalQuery}). So input read by the background query is not given
 * to an input opened as `/dev/tty`, and is lost if stdin is not read too.
 *
 * @param {number} fd The descriptor.
 * @returns {boolean} Whether it is stdin's terminal.
 */
function isStdinTerminal(fd) {
  try {
    if (!isatty(0) || !isatty(fd)) {
      return false;
    }

    const stdinStat = fstatSync(0);
    const fdStat    = fstatSync(fd);

    return stdinStat.isCharacterDevice() && (stdinStat.rdev === fdStat.rdev);
  } catch {
    return false;
  }
}

/**
 * Asks the terminal for its background color, for `Fvi.run()`, on behalf of
 * the output's terminal, keeping any input the exchange read on stdin's behalf
 * in {@link stdinPending}.
 *
 * @param {number} outputFd The descriptor of the output: stdout, or a file
 *   opened by {@link openOutput}.
 * @returns {?{ r: number, g: number, b: number }} The color, or `null` if
 *   there was no usable answer.
 */
function queryBackground(outputFd) {
  const { color, stdinInput } = TerminalQuery.queryBackground(outputFd);

  if (stdinInput.length !== 0) {
    const joined = new Uint8Array(stdinPending.length + stdinInput.length);

    joined.set(stdinPending, 0);
    joined.set(stdinInput, stdinPending.length);
    stdinPending = joined;
  }

  return color;
}

/**
 * Reads some bytes from stdin, or from another descriptor on stdin's
 * terminal: first any of {@link stdinPending}, and then from the descriptor,
 * as {@link readSome} does.
 *
 * @param {number} fd The descriptor, `0` or another on stdin's terminal.
 * @param {Uint8Array} buffer The buffer to read into.
 * @returns {number} How many bytes were read; `0` at the end of the input.
 * @throws {Error} Thrown on a read failure.
 */
function readStdin(fd, buffer) {
  if ((stdinPending.length === 0) || (buffer.length === 0)) {
    return readSome(fd, buffer);
  }

  const count = Math.min(buffer.length, stdinPending.length);

  buffer.set(stdinPending.subarray(0, count));
  stdinPending = stdinPending.subarray(count);

  return count;
}

/**
 * Reads some bytes from an input, blocking until at least one is available
 * or the input ends.
 *
 * @param {number} fd The open file descriptor to read.
 * @param {Uint8Array} buffer The buffer to read into.
 * @returns {number} How many bytes were read; `0` at the end of the input.
 * @throws {Error} Thrown on a read failure.
 */
function readSome(fd, buffer) {
  return SyncIoUtil.readSome(
    () => readSync(fd, buffer, 0, buffer.length, null), pause);
}

/**
 * Gets the version of this program: the one baked in by a standalone build
 * (`FVI_VERSION`, which `src/tester/build/build-sea.js` defines when it
 * bundles this file), or else the one in the package manifest beside this
 * file.
 *
 * @returns {string} The version.
 */
function versionOf() {
  if (typeof FVI_VERSION === 'string') {
    return FVI_VERSION;
  }

  const manifestUrl = new URL('../package.json', import.meta.url);

  return JSON.parse(readFileSync(manifestUrl, 'utf-8')).version;
}

/**
 * Main entry point.
 */
async function main() {
  await Fabrival.init();

  const { argv, env } = process;
  const isTTY         = isatty(1);
  const stderrIsTTY   = isatty(2);
  // `argv[0]` is the Node executable and `argv[1]` the program (this script,
  // or under a standalone build the binary itself); the tool's own `argv`
  // starts at the program.
  const status = Fvi.run(argv.slice(2), {
    version:         versionOf(),
    argv:            argv.slice(1),
    isTTY,
    // A terminal's stream leaves its descriptor blocking, and stdin as it was.
    columns:         isTTY ? (process.stdout.columns ?? null) : null,
    stderrIsTTY,
    stderrColumns:   stderrIsTTY ? (process.stderr.columns ?? null) : null,
    env,
    queryBackground: () => queryBackground(1),
    write,
    openSource,
    openOutput
  });

  process.exit(status);
}

main();
