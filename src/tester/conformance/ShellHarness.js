import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { env, execPath, kill } from 'node:process';
import { fileURLToPath } from 'node:url';

/**
 * The shell side of the conformance harness, as `conformance/README.md`
 * ("The harness") specifies it: a directory of wrappers (`fvi`, which runs
 * the implementation under test, `flan`, which runs its `flan` if it has one,
 * `quote`, and `session`) put first on the `PATH`, and
 * the running of command lines by `bash -c` in an environment of just that
 * `PATH` and `HOME`. Node-only. The conformance runner (`run-cli.js`) and the
 * manual's example check (`../lint/check-examples.js`) both run their command
 * lines through it.
 */
export class ShellHarness {
  /** @type {string} The wrappers' directory. */
  #binDir;

  /**
   * Constructs an instance. Use {@link ShellHarness.make} to make the
   * wrappers too.
   *
   * @param {string} binDir The wrappers' directory, already populated.
   */
  constructor(binDir) {
    this.#binDir = binDir;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The wrappers' directory. */
  get binDir() {
    return this.#binDir;
  }

  /**
   * Runs one command line by `bash -c`, with `set -o pipefail` in effect,
   * in the given working directory, with stdin empty, and in a session of
   * its own, so with no controlling terminal: the developer's terminal is
   * not the case's, any more than their environment variables are (a
   * program's `terminal.isPresent` is `false` for every case).
   *
   * @param {string} commandText The command line.
   * @param {string} cwd The working directory, which is also `HOME`.
   * @param {number} [timeoutMs] Milliseconds before the command's process group
   *   is killed with `SIGKILL` (default:
   *   {@link ShellHarness.DEFAULT_TIMEOUT_MS}; `0` disables the timeout).
   * @returns {Promise<{ status: ?number, signal: ?string, stdout: Buffer,
   *   stderr: Buffer, timedOut: boolean }>} The outcome.
   */
  run(commandText, cwd, timeoutMs = ShellHarness.DEFAULT_TIMEOUT_MS) {
    return new Promise((resolvePromise, reject) => {
      const child = spawn('bash', ['-c', `set -o pipefail\n${commandText}`], {
        cwd,
        env:      { PATH: `${this.#binDir}:${env.PATH ?? ''}`, HOME: cwd },
        stdio:    ['ignore', 'pipe', 'pipe'],
        // A new session (`setsid()`), which has no controlling terminal and
        // puts the command and all its descendants in their own process group.
        detached: true
      });
      const out      = [];
      const err      = [];
      let   timedOut = false;
      let   timer    = null;

      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          timedOut = true;
          if (child.pid !== undefined) {
            try {
              kill(-child.pid, 'SIGKILL');
            } catch {
              try {
                child.kill('SIGKILL');
              } catch {
                // Process already exited.
              }
            }
          }
        }, timeoutMs);
      }

      const clear = () => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
      };

      child.stdout.on('data', (chunk) => out.push(chunk));
      child.stderr.on('data', (chunk) => err.push(chunk));
      child.on('error', (e) => {
        clear();
        reject(e);
      });
      child.on('close', (status, signal) => {
        clear();
        resolvePromise({
          status,
          signal:   signal ?? null,
          stdout:   Buffer.concat(out),
          stderr:   Buffer.concat(err),
          timedOut
        });
      });
    });
  }

  //
  // Static members
  //

  /**
   * @type {number} Default per-command timeout in milliseconds (60 seconds).
   */
  static DEFAULT_TIMEOUT_MS = 60_000;

  /**
   * @type {number} Largest timeout in milliseconds that Node's `setTimeout()`
   * accepts without overflowing a signed 32-bit integer (`2^31 - 1` ms).
   */
  static MAX_TIMEOUT_MS = 2_147_483_647;

  /**
   * @type {string} The path of the script which runs a command in a
   * pseudo-terminal. It is in Python, as Node has no way to make one by itself.
   */
  static #SESSION = fileURLToPath(new URL('./session.py', import.meta.url));

  /**
   * @type {RegExp} Matcher for a diagnostic of something not supported yet: its
   * location, if any, and what it says up to that.
   */
  static #UNSUPPORTED_REGEX =
    /^(?:(?:\([^)]*\)|\S+?):\d+:\d+(?:-[\d:]+)?: )?(.*?\bnot (?:supported yet|yet implemented)\b)/i;

  /**
   * Parses a `--timeout=<seconds>` value into milliseconds for {@link #run}.
   * `0` disables the timeout; positive values must round to an integer in
   * `1..=MAX_TIMEOUT_MS` (rejecting sub-millisecond positives that would round
   * to `0`, and values above Node's 32-bit timer limit that would overflow to
   * `1` ms).
   *
   * @param {string} raw The raw seconds string after `--timeout=`.
   * @returns {?number} Milliseconds (`0` to disable), or `null` if invalid.
   */
  static parseTimeoutMs(raw) {
    if (typeof raw !== 'string') {
      return null;
    }

    const trimmed = raw.trim();

    if (trimmed === '') {
      return null;
    }

    const sec = Number(trimmed);

    if (!Number.isFinite(sec) || (sec < 0)) {
      return null;
    } else if (sec === 0) {
      // Reject positive values that underflow to 0 (e.g. `1e-400`); only an
      // explicit zero (no non-zero mantissa digit) disables the timeout.
      const mantissa = trimmed.split(/[eE]/)[0];

      return /[1-9]/.test(mantissa) ? null : 0;
    }

    const ms = Math.round(sec * 1000);

    if ((ms < 1) || (ms > ShellHarness.MAX_TIMEOUT_MS)) {
      return null;
    }

    return ms;
  }

  /**
   * Detects abnormal process failures (timeouts, signals, crashes, panics, or
   * shell/harness execution errors) that must never be absorbed as expected
   * failures (`xfail`).
   *
   * @param {{ status: number, stderr: Buffer }} command The expected command
   *   section.
   * @param {{ status: ?number, signal?: ?string, stderr: Buffer,
   *   timedOut?: boolean }} result The observed command outcome.
   * @param {number} timeoutSeconds Timeout limit in seconds, for reporting.
   * @returns {?string} Description of the non-xfailable failure, or `null` if
   *   the process exited normally without crashing.
   */
  static unexpectedFailureOf(command, result, timeoutSeconds) {
    if (result.timedOut) {
      return `timed out after ${timeoutSeconds}s`;
    }

    if ((result.signal !== undefined) && (result.signal !== null)) {
      return `terminated by signal ${result.signal}`;
    }

    if (result.status === null) {
      return 'terminated abnormally (no exit status)';
    }

    if ((result.status >= 128) && (result.status !== command.status)) {
      return `terminated by signal (exit status ${result.status})`;
    }

    if (((result.status === 126) || (result.status === 127))
      && (result.status !== command.status)) {
      return `harness command error (exit status ${result.status})`;
    }

    const stderrText = result.stderr.toString('utf8');

    if (stderrText.includes('panicked at ')
      || ((result.status === 101) && (command.status !== 101))) {
      return `process panicked (exit status ${result.status})`;
    }

    return null;
  }

  /**
   * Indicates whether a failing command's outcome matches an unsupported-
   * feature diagnostic (rather than silently succeeding with a wrong answer or
   * failing with an unrelated error). Used when judging `--xfail-file` entries
   * so that expected-failure markers cannot mask wrong-value regressions.
   *
   * @param {{ text?: string }} command The `CommandSection`.
   * @param {{ status: ?number, stdout: Buffer, stderr: Buffer }} result The
   *   command outcome.
   * @returns {boolean} `true` iff the outcome is an unsupported-feature
   *   failure.
   */
  static isExpectedUnsupportedFailure(command, result) {
    const cmdText = command.text ?? '';

    if (ShellHarness.unsupportedReasonOf(command, result) !== null) {
      return true;
    }

    // Commands that explicitly discard stderr (`2>/dev/null`) hide the
    // unsupported diagnostic; still require a non-zero exit so a wrong value
    // exiting 0 is never masked.
    if (cmdText.includes('2>/dev/null')
      && (result.status !== 0)
      && (result.stderr.length === 0)) {
      return true;
    }

    return false;
  }

  /**
   * Gets what a command says is not supported, from the diagnostic it wrote (on
   * stderr, or on stdout where the command sends that there). In a pipeline
   * where both `flan` and a stub `fvi` write an unsupported diagnostic, any
   * other diagnostic takes precedence over `fvi: Not yet implemented` so the
   * result does not depend on which process wrote to stderr first.
   *
   * @param {{ text?: string }} command The `CommandSection`.
   * @param {{ stdout: Buffer, stderr: Buffer }} result The command outcome.
   * @returns {?string} The sentence which says so, without its location and its
   *   period, or `null` if it wrote none.
   */
  static unsupportedReasonOf(command, result) {
    const streams = (command.text ?? '').includes('2>&1')
      ? [result.stderr, result.stdout]
      : [result.stderr];

    const lines    = streams.flatMap((s) => s.toString('utf8').split('\n'));
    let   fallback = null;

    for (const line of lines) {
      const found = ShellHarness.#UNSUPPORTED_REGEX.exec(line);

      if (found !== null) {
        if (found[1] !== 'fvi: Not yet implemented') {
          return found[1];
        }
        fallback ??= found[1];
      }
    }

    return fallback;
  }

  /**
   * Gets how to run a tool given by its path: under this process's Node for a
   * JavaScript file (`.js`), and as itself otherwise.
   *
   * @param {string} path The path.
   * @returns {Array<string>} The command and its arguments.
   */
  static commandOfPath(path) {
    return path.endsWith('.js') ? [execPath, path] : [path];
  }

  /**
   * Makes the wrappers' directory, `<runDir>/bin`, and an instance which
   * runs command lines with it.
   *
   * @param {string} runDir The directory for a run's scratch files.
   * @param {Array<string>} command How to run the implementation under test:
   *   a command and its arguments.
   * @param {?Array<string>} [flanCommand] How to run its `flan`, likewise,
   *   or `null` (the default) if it has none, in which case there is no
   *   `flan` wrapper.
   * @returns {Promise<ShellHarness>} The instance.
   */
  static async make(runDir, command, flanCommand = null) {
    const binDir = join(runDir, 'bin');

    await mkdir(binDir);

    // The command runs from a case's working directory, so a relative path
    // among its words (as a hand run might give) has to become absolute.
    const wrapperOf = (cmd) => {
      const words = cmd.map(
        (word) => (word.includes('/') && existsSync(word)) ? resolve(word) : word);

      return `#!/bin/bash\nexec ${words.map(ShellHarness.shellQuote).join(' ')} "$@"\n`;
    };
    const quote    = '#!/bin/bash\nexec fvi --read-format=string:whole-file it "$@"\n';
    const session  = wrapperOf(['python3', ShellHarness.#SESSION]);
    const wrappers = [
      ['fvi', wrapperOf(command)], ['quote', quote], ['session', session]
    ];

    if (flanCommand !== null) {
      wrappers.push(['flan', wrapperOf(flanCommand)]);
    }

    for (const [name, text] of wrappers) {
      const path = join(binDir, name);
      await writeFile(path, text);
      await chmod(path, 0o755);
    }

    return new ShellHarness(binDir);
  }

  /**
   * Runs tasks (typically each running a command line) with a concurrency
   * limit, preserving order in the result.
   *
   * @param {Array<Function>} tasks The tasks, each returning a promise.
   * @param {number} jobs Maximum concurrency.
   * @returns {Promise<Array<*>>} The results.
   */
  static async runAll(tasks, jobs) {
    const results = new Array(tasks.length);
    let   next    = 0;

    async function worker() {
      while (next < tasks.length) {
        const i = next++;
        results[i] = await tasks[i]();
      }
    }

    await Promise.all(Array.from({ length: jobs }, worker));

    return results;
  }

  /**
   * Quotes a word for the shell.
   *
   * @param {string} word The word.
   * @returns {string} The quoted word.
   */
  static shellQuote(word) {
    return `'${word.replace(/'/g, '\'\\\'\'')}'`;
  }

  static {
    Object.freeze(this);
  }
}
