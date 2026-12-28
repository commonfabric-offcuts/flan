import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { env } from 'node:process';

import { BaseBuild } from './BaseBuild.js';
import { RunOutcome } from './RunOutcome.js';

/**
 * An `fvi` or `flan` executable (the standalone binary, the Rust CLI, or any
 * other), run as a process for each run: stdin through a pipe, stdout and
 * stderr through pipes, in a directory of its own that holds the run's files,
 * with an environment of just `PATH` and `HOME` (that directory), as the
 * conformance harness has it. Node-only.
 */
export class ExecutableBuild extends BaseBuild {
  /** @type {string} The directory under which each run gets its own. */
  #workDir;

  /** @type {?number} The most a run may take, in msec, or `null`. */
  #timeoutMsec;

  /**
   * Constructs an instance.
   *
   * @param {string} path The executable.
   * @param {string} workDir The directory under which each run gets a
   *   scratch directory of its own, removed after the run.
   * @param {?number} [timeoutMsec] The most a run may take, in msec, after
   *   which it is killed, or `null` for no limit.
   */
  constructor(path, workDir, timeoutMsec = null) {
    super(path);
    this.#workDir     = workDir;
    this.#timeoutMsec = timeoutMsec;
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
   * status `-1`, with the signal's name after what was written to stderr. One
   * which is killed at the time limit is {@link RunOutcome.TIMED_OUT}, whatever
   * it wrote, which would depend on how fast it ran.
   *
   * @override
   */
  async _impl_run(args, stdin, files) {
    const scratch = await mkdtemp(join(this.#workDir, 'run-'));
    const dir     = join(scratch, BaseBuild.DIRECTORY_NAME);

    try {
      await mkdir(dir);

      for (const [name, bytes] of files) {
        const path = join(dir, name);

        if (name.endsWith('/')) {
          await mkdir(path, { recursive: true });
          continue;
        } else if (dirname(path) !== dir) {
          await mkdir(dirname(path), { recursive: true });
        }

        await writeFile(path, bytes);
      }

      return await this.#spawn(args, stdin, dir);
    } finally {
      await rm(scratch, { recursive: true, force: true });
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
      let   timedOut = false;
      const timer    = (this.#timeoutMsec === null)
        ? null
        : setTimeout(() => {
          timedOut = true;
          child.kill('SIGKILL');
        }, this.#timeoutMsec);

      child.stdout.on('data', (chunk) => out.push(chunk));
      child.stderr.on('data', (chunk) => err.push(chunk));
      child.on('error', reject);
      child.on('close', (status, signal) => {
        if (timer !== null) {
          clearTimeout(timer);
        }

        if (timedOut) {
          resolve(RunOutcome.TIMED_OUT);
          return;
        }

        const stdout = ExecutableBuild.#DECODER.decode(Buffer.concat(out));
        let   stderr = ExecutableBuild.#DECODER.decode(Buffer.concat(err));

        if (status === null) {
          stderr += `(ended by ${signal})\n`;
        }

        resolve(new RunOutcome(status ?? -1, stdout, stderr));
      });

      // A run that ends before reading all of stdin closes the pipe. That is
      // not an error of the tool's.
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
