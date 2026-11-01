#!/usr/bin/env node
/**
 * The `fvi` CLI, per `docs/manual/fvi.md`: the Node-facing layer only. The
 * tool itself is `Fvi.run()`; this file supplies it with the real stdout,
 * stderr, files, terminal facts, and version, and exits with its status.
 */

import { closeSync, openSync, readFileSync, readSync, writeSync } from 'node:fs';
import { argv, env, exit, stdout } from 'node:process';

import { Fabrival } from '@this/fabrival';

import { TerminalQuery } from '#p/TerminalQuery';
import { Fvi } from '#x/Fvi';

/**
 * @type {Int32Array} A cell to wait on, for pausing when a non-blocking input
 * has nothing to read yet.
 */
const WAIT_CELL = new Int32Array(new SharedArrayBuffer(4));

/**
 * @type {number} How long to pause, in milliseconds, the first time in a row
 * that a non-blocking input has nothing to read yet. Each further empty read
 * doubles the pause, up to {@link WAIT_MAX_MSEC}, so that a long wait is not
 * a busy loop; a successful read resets it.
 */
const WAIT_INITIAL_MSEC = 10;

/** @type {number} The longest pause between empty reads, in milliseconds. */
const WAIT_MAX_MSEC = 500;

/**
 * Writes text to stdout or stderr, synchronously. If the reader has gone away
 * (`EPIPE`, as with `fvi ... | head`), exits quietly.
 *
 * @param {number} fd The file descriptor, `1` or `2`.
 * @param {string} text The text.
 */
function write(fd, text) {
  try {
    writeSync(fd, text);
  } catch (e) {
    if (e.code === 'EPIPE') {
      exit(0);
    }
    throw e;
  }
}

/**
 * Opens an input for reading in chunks: a file, or stdin for `-`.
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

  return {
    read:  (buffer) => readSome(fd, buffer),
    close: () => {
      if (fd !== 0) {
        closeSync(fd);
      }
    }
  };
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
  let waitMsec = WAIT_INITIAL_MSEC;

  for (;;) {
    try {
      return readSync(fd, buffer, 0, buffer.length, null);
    } catch (e) {
      switch (e.code) {
        case 'EAGAIN': {
          // A non-blocking input (as stdin can be) with nothing to read yet.
          Atomics.wait(WAIT_CELL, 0, 0, waitMsec);
          waitMsec = Math.min(waitMsec * 2, WAIT_MAX_MSEC);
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
function main() {
  Fabrival.init();

  const isTTY  = Boolean(stdout.isTTY);
  // `argv[0]` is the Node executable and `argv[1]` the program (this script,
  // or under a standalone build the binary itself); the tool's own `argv`
  // starts at the program.
  const status = Fvi.run(argv.slice(2), {
    version:         versionOf(),
    argv:            argv.slice(1),
    isTTY,
    columns:         isTTY ? (stdout.columns ?? null) : null,
    env,
    queryBackground: () => TerminalQuery.queryBackground(),
    write,
    openSource
  });

  exit(status);
}

main();
