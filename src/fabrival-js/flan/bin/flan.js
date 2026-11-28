#!/usr/bin/env node
/**
 * The `flan` CLI, per `docs/manual/flan-cmd/README.md`: the Node-facing layer
 * only. The tool itself is `Flan.run()`; this file supplies it with the real
 * stdout, stderr, files, terminal facts, and version, and exits with its
 * status. As in `fvi`'s `bin/fvi.js`, `process` is the global here, never an
 * import of `node:process`, and the descriptors are read and written directly
 * and synchronously (see that file).
 */

import { closeSync, openSync, readFileSync, readSync, writeSync } from 'node:fs';
import { isatty } from 'node:tty';

import { SyncIoUtil, TerminalQuery } from '@this/cli-common';
import { Fabrival } from '@this/fabrival';

import { Flan } from '#x/Flan';

/**
 * @type {Int32Array} A cell to wait on, for pausing when a non-blocking input
 * has nothing to read yet or a non-blocking output has no room yet.
 */
const WAIT_CELL = new Int32Array(new SharedArrayBuffer(4));

/** @type {TextEncoder} The encoder for {@link write}. */
const ENCODER = new TextEncoder();

/**
 * @type {Uint8Array} Where {@link write} encodes text: big enough for a whole
 * batch of output (three bytes per UTF-16 code unit at most), and reused.
 */
const WRITE_BUFFER = new Uint8Array(Flan.OUTPUT_BUFFER_SIZE * 3);

/**
 * Writes text to stdout or stderr, synchronously, all of it, pausing while a
 * non-blocking pipe is full. If the reader has gone away (`EPIPE`), exits
 * quietly.
 *
 * @param {number} fd The descriptor.
 * @param {string} text The text.
 */
function write(fd, text) {
  const writeOnce = (bytes, offset, length) =>
    writeSync(fd, bytes, offset, length);

  try {
    for (let rest = text; rest !== '';) {
      const { read, written } = ENCODER.encodeInto(rest, WRITE_BUFFER);

      SyncIoUtil.writeAll(WRITE_BUFFER.subarray(0, written), writeOnce, pause);
      rest = rest.slice(read);
    }
  } catch (e) {
    if (/** @type {*} */ (e).code === 'EPIPE') {
      process.exit(0);
    }
    throw e;
  }
}

/**
 * Pauses, for {@link SyncIoUtil}'s retries.
 *
 * @param {number} msec How long, in milliseconds.
 */
function pause(msec) {
  Atomics.wait(WAIT_CELL, 0, 0, msec);
}

/**
 * Opens a file to read, or stdin for `-`.
 *
 * @param {string} path The path.
 * @returns {{ read: (buffer: Uint8Array) => number, close: () => void }} The
 *   open input.
 * @throws {Error} Thrown, saying why, if it cannot be opened.
 */
function openSource(path) {
  let fd;

  try {
    fd = (path === '-') ? 0 : openSync(path, 'r');
  } catch {
    throw new Error('Cannot open file.');
  }

  return {
    read: (buffer) => SyncIoUtil.readSome(
      () => readSync(fd, buffer, 0, buffer.length, null), pause),
    close: () => {
      if (fd !== 0) {
        closeSync(fd);
      }
    }
  };
}

/**
 * Gets the tool's version: the one the standalone build defines
 * (`FLAN_VERSION`, which `src/tester/build/build-sea.js` defines when it
 * bundles the tool), or else the package manifest's.
 *
 * @returns {string} The version.
 */
function versionOf() {
  if (typeof FLAN_VERSION === 'string') {
    return FLAN_VERSION;
  }

  const manifestUrl = new URL('../package.json', import.meta.url);

  return JSON.parse(readFileSync(manifestUrl, 'utf-8')).version;
}

/**
 * Runs the tool and exits with its status.
 */
async function main() {
  await Fabrival.init();

  const { argv, env } = process;
  const isTTY         = isatty(1);
  const stderrIsTTY   = isatty(2);
  // `argv[0]` is the Node executable and `argv[1]` the program (this script,
  // or under a standalone build the binary itself); the tool's own `argv`
  // starts at the program.
  const status = Flan.run(argv.slice(2), {
    version:         versionOf(),
    argv:            argv.slice(1),
    isTTY,
    columns:         isTTY ? (process.stdout.columns ?? null) : null,
    stderrIsTTY,
    stderrColumns:   stderrIsTTY ? (process.stderr.columns ?? null) : null,
    env,
    // What the exchange reads of the user's typing is dropped: `flan` reads
    // stdin only for a program given as `-`, which is read before any query.
    queryBackground: () => TerminalQuery.queryBackground(1).color,
    write,
    openSource
  });

  process.exit(status);
}

main();
