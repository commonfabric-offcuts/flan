import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { env } from 'node:process';

import { BaseBuild } from './BaseBuild.js';
import { RunOutcome } from './RunOutcome.js';

/**
 * An `fvi` executable (the standalone binary, the Rust CLI, or any other),
 * run as a process for each run: stdin through a pipe, stdout and stderr
 * through pipes, in a scratch directory of its own that holds the run's
 * `--read-from` files, with an environment of just `PATH` and `HOME` (the
 * scratch directory), as the conformance harness has it. Node-only.
 */
export class ExecutableBuild extends BaseBuild {
  /** @type {string} The directory under which each run gets its own. */
  #workDir;

  /**
   * Constructs an instance.
   *
   * @param {string} path The executable.
   * @param {string} workDir The directory under which each run gets a
   *   scratch directory of its own, removed after the run.
   */
  constructor(path, workDir) {
    super(path);
    this.#workDir = workDir;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @override */
  _impl_kind() {
    return 'executable, run as a process';
  }

  /** @override */
  _impl_prefersSeries() {
    return true;
  }

  /**
   * A process that ends by a signal has no exit status: its outcome has the
   * status `-1`, with the signal's name after what was written to stderr.
   *
   * @override
   */
  async _impl_run(args, stdin, files) {
    const dir = await mkdtemp(join(this.#workDir, 'run-'));

    try {
      for (const [name, bytes] of files) {
        await writeFile(join(dir, name), bytes);
      }

      return await this.#spawn(args, stdin, dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /**
   * Runs the executable once.
   *
   * @param {ReadonlyArray<string>} args The arguments.
   * @param {Uint8Array} stdin The bytes of stdin.
   * @param {string} dir The working directory, which is also `HOME`.
   * @returns {Promise<RunOutcome>} The outcome.
   */
  #spawn(args, stdin, dir) {
    return new Promise((resolve, reject) => {
      const child = spawn(this.path, [...args], {
        cwd:   dir,
        env:   { PATH: env.PATH ?? '', HOME: dir },
        stdio: ['pipe', 'pipe', 'pipe']
      });
      const out = [];
      const err = [];

      child.stdout.on('data', (chunk) => out.push(chunk));
      child.stderr.on('data', (chunk) => err.push(chunk));
      child.on('error', reject);
      child.on('close', (status, signal) => {
        const stdout = ExecutableBuild.#DECODER.decode(Buffer.concat(out));
        let   stderr = ExecutableBuild.#DECODER.decode(Buffer.concat(err));

        if (status === null) {
          stderr += `(ended by ${signal})\n`;
        }

        resolve(new RunOutcome(status ?? -1, stdout, stderr));
      });

      // A run that ends before reading all of stdin closes the pipe; that is
      // its business, not an error of the tool's.
      child.stdin.on('error', () => null);
      child.stdin.end(stdin);
    });
  }

  //
  // Static members
  //

  /** @type {TextDecoder} Decoder of what a run writes. */
  static #DECODER = new TextDecoder();

  static {
    Object.freeze(this);
  }
}
