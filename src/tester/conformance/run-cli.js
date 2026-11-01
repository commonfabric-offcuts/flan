/**
 * Runs any `fvi` against the conformance cases through a real shell, and
 * reports. Implementation-agnostic: this is the one judge for every `fvi`
 * build, and the harness contract it implements is specified in
 * `conformance/README.md` ("The harness").
 *
 *     node run-cli.js [--jobs=<n>] [--only=<text>] [--library=<index.js>] \
 *         [--update] <conformance-dir> <command> [<arg>...]
 *
 * `<command>` plus `<arg>`s is how to run `fvi`: the runner puts a wrapper
 * named `fvi` which runs exactly that, and a `quote` wrapper, first on the
 * `PATH` of every command line it runs. Each case file gets a fresh
 * temporary working directory holding its file sections; each command line
 * runs as `bash -c` with `set -o pipefail`, in an environment of just `PATH`
 * (the wrappers' directory, then this process's `PATH`) and `HOME` (the
 * working directory); its stdout and stderr are compared bytewise with the
 * case's expectations (stdout as a string value when the command line ends
 * in `| quote` and the expectation is written out) and its status with the
 * case's `exit`. `--only` restricts the run to files whose path contains the
 * given text; `--jobs` sets how many commands run at once (default 8).
 * `--library` names the library's entry point, used to decode `values`
 * sections and to read `| quote` outputs (default: the built JS tree beside
 * this tooling).
 *
 * With `--update`, instead of judging, the runner rewrites each case file's
 * expectations to what the commands produced, as `conformance/README.md`
 * ("Updating expectations") specifies, through `CaseUpdater`, and reports
 * what it changed and what it kept for review. Review is `git diff`.
 *
 * Exits 0 if every case passes (or, with `--update`, once the files are
 * written), 1 if any fails, 2 on usage problems.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { argv, env, exit, hrtime } from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { CaseFile } from './CaseFile.js';
import { CommandLine } from './CommandLine.js';
import { loadFiles } from './FileLoader.js';
import { QuotedOutput } from './QuotedOutput.js';
import { CaseUpdater } from './UpdateCases.js';
import { ValuesDecoder } from './ValuesDecoder.js';

/** @type {string} The directory this script is in. */
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

/**
 * @type {string} Where the built JS library's entry point is, relative to
 * this script's place in the built tester tree.
 */
const DEFAULT_LIBRARY =
  join(SCRIPT_DIR, '..', '..', 'fabrival-js', 'node_modules', '@this',
    'fabrival', 'index.js');

/**
 * Quotes a word for the shell.
 *
 * @param {string} word The word.
 * @returns {string} The quoted word.
 */
function shellQuote(word) {
  return `'${word.replace(/'/g, '\'\\\'\'')}'`;
}

/**
 * Makes the directory of wrappers that a case's command line finds first on
 * its `PATH`: `fvi`, which runs the implementation under test, and `quote`.
 *
 * @param {string} runDir The directory for this run's scratch files.
 * @param {Array<string>} command How to run the implementation.
 * @returns {Promise<string>} The wrappers' directory.
 */
async function makeBinDir(runDir, command) {
  const binDir = join(runDir, 'bin');

  await mkdir(binDir);

  // The command runs from a case's working directory, so a relative path
  // among its words (as a hand run might give) has to become absolute.
  const words = command.map(
    (word) => (word.includes('/') && existsSync(word)) ? resolve(word) : word);
  const fvi   = `#!/bin/bash\nexec ${words.map(shellQuote).join(' ')} "$@"\n`;
  const quote = '#!/bin/bash\nexec fvi --read-format=string:whole-file value "$@"\n';

  for (const [name, text] of [['fvi', fvi], ['quote', quote]]) {
    const path = join(binDir, name);
    await writeFile(path, text);
    await chmod(path, 0o755);
  }

  return binDir;
}

/**
 * Runs one command line in the given working directory.
 *
 * @param {string} commandText The command line.
 * @param {string} cwd The working directory.
 * @param {string} binDir The wrappers' directory.
 * @returns {Promise<{ status: ?number, stdout: Buffer, stderr: Buffer }>}
 *   The outcome.
 */
function runCommand(commandText, cwd, binDir) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn('bash', ['-c', `set -o pipefail\n${commandText}`], {
      cwd,
      env:   { PATH: `${binDir}:${env.PATH ?? ''}`, HOME: cwd },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const out = [];
    const err = [];

    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('error', reject);
    child.on('close', (status) => {
      resolvePromise({
        status, stdout: Buffer.concat(out), stderr: Buffer.concat(err)
      });
    });
  });
}

/**
 * Indicates whether two byte sequences are equal.
 *
 * @param {Uint8Array} a One.
 * @param {Uint8Array} b The other.
 * @returns {boolean} `true` iff they are equal.
 */
function bytesEqual(a, b) {
  return (a.length === b.length) && a.every((x, i) => x === b[i]);
}

/**
 * Renders bytes for the report: as text, with any escape characters shown
 * as `^[`.
 *
 * @param {Uint8Array} bytes The bytes.
 * @returns {string} The rendering, indented.
 */
function show(bytes) {
  const text = Buffer.from(bytes)
    .toString('utf8')
    .split('\x1b')
    .join('^[');
  return text.replace(/\n$/, '').replace(/^/gm, '      ');
}

/**
 * Tells whether a command's stdout is compared as a string value: it pipes
 * through `quote` and its expectation is written out in the case.
 *
 * @param {object} command The `Command`.
 * @returns {boolean} `true` iff so.
 */
function comparesAsString(command) {
  return command.stdoutIsLiteral && CommandLine.endsInQuote(command.text);
}

/**
 * Checks a command's stdout against its expectation, as bytes or as a
 * string value.
 *
 * @param {object} command The `Command`.
 * @param {Buffer} stdout The actual stdout.
 * @param {{ compare: Function }} quoted The comparer for `| quote` outputs.
 * @returns {?string} A problem description, or `null` if it matches.
 */
function stdoutProblemOf(command, stdout, quoted) {
  if (!comparesAsString(command)) {
    return bytesEqual(stdout, command.stdout) ? null : 'stdout differs';
  }

  return quoted.compare(command.stdout, stdout).problem;
}

/**
 * Checks one command's outcome against its expectations.
 *
 * @param {object} command The `Command`.
 * @param {{ status: ?number, stdout: Buffer, stderr: Buffer }} result The
 *   outcome.
 * @param {{ compare: Function }} quoted The comparer for `| quote` outputs.
 * @returns {?string} A problem description, or `null` if it passed.
 */
function problemOf(command, result, quoted) {
  const problems = [];

  if (result.status !== command.status) {
    problems.push(`exit status ${result.status}; expected ${command.status}`);
  }

  const stdoutProblem = stdoutProblemOf(command, result.stdout, quoted);

  if (stdoutProblem !== null) {
    problems.push(stdoutProblem);
  }
  if (!bytesEqual(result.stderr, command.stderr)) {
    problems.push('stderr differs');
  }

  return (problems.length === 0) ? null : problems.join('; ');
}

/**
 * Prints one failure.
 *
 * @param {string} path The case file path.
 * @param {object} command The `Command`.
 * @param {string} problem The problem.
 * @param {{ status: ?number, stdout: Buffer, stderr: Buffer }} result The
 *   outcome.
 * @param {{ compare: Function }} quoted The comparer for `| quote` outputs.
 */
function report(path, command, problem, result, quoted) {
  const lines = [
    `FAIL ${path}:${command.line}`,
    `  problem: ${problem}`,
    `  command: ${command.text}`,
    `  exit:    ${result.status} (expected ${command.status})`
  ];

  if (comparesAsString(command)) {
    const { equal, expected, actual } =
      quoted.compare(command.stdout, result.stdout);
    if (!equal) {
      lines.push(`  expected string:\n${show(Buffer.from(expected))}`);
      lines.push(`  actual string:\n${show(Buffer.from(actual ?? ''))}`);
      if (actual === null) {
        lines.push(`  actual stdout:\n${show(result.stdout)}`);
      }
    }
  } else if (!bytesEqual(result.stdout, command.stdout)) {
    lines.push(`  expected stdout:\n${show(command.stdout)}`);
    lines.push(`  actual stdout:\n${show(result.stdout)}`);
  }
  if (!bytesEqual(result.stderr, command.stderr)) {
    lines.push(`  expected stderr:\n${show(command.stderr)}`);
    lines.push(`  actual stderr:\n${show(result.stderr)}`);
  }

  console.log(lines.join('\n'));
}

/**
 * Runs tasks with a concurrency limit, preserving order in the result.
 *
 * @param {Array<Function>} tasks The tasks, each returning a promise.
 * @param {number} jobs Maximum concurrency.
 * @returns {Promise<Array<*>>} The results.
 */
async function runAll(tasks, jobs) {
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
 * Rewrites the case files from the observed outcomes, and reports.
 *
 * @param {string} dir The conformance directory.
 * @param {Array<{ path: string, text: string }>} sources The files as
 *   loaded, for telling a rewritten text from the original.
 * @param {Array<{ file: object, cmd: object, result: object }>} results The
 *   outcomes, in file and command order.
 * @param {{ contentOf: Function }} quoted The comparer for `| quote` outputs.
 */
async function updateFiles(dir, sources, results, quoted) {
  const originals = new Map(sources.map((s) => [s.path, s.text]));
  const byFile    = new Map();

  for (const { file, result } of results) {
    if (!byFile.has(file)) {
      byFile.set(file, []);
    }
    byFile.get(file).push(result);
  }

  let filesTouched = 0;
  let changed      = 0;
  let kept         = 0;

  for (const [file, observations] of byFile) {
    const update = CaseUpdater.update(file, observations, quoted);

    for (const { command, note } of update.kept) {
      kept++;
      console.log(`${file.path}:${command.line}: ${note}`);
    }

    changed += update.changed;

    if (update.text !== originals.get(file.path)) {
      filesTouched++;
      await writeFile(join(dir, file.path), update.text);
    }
  }

  console.log(`Updated: ${changed} command(s) in ${filesTouched} file(s); ${kept} kept for review.`);
}

async function main() {
  let   jobs    = 8;
  let   only    = null;
  let   library = DEFAULT_LIBRARY;
  let   update  = false;
  const rest    = [];

  for (const arg of argv.slice(2)) {
    if (rest.length > 0) {
      rest.push(arg);
    } else if (arg.startsWith('--jobs=')) {
      jobs = Number(arg.slice('--jobs='.length));
    } else if (arg.startsWith('--only=')) {
      only = arg.slice('--only='.length);
    } else if (arg.startsWith('--library=')) {
      library = arg.slice('--library='.length);
    } else if (arg === '--update') {
      update = true;
    } else {
      rest.push(arg);
    }
  }

  const [dir, ...command] = rest;

  if (!(dir && (command.length > 0)
      && Number.isInteger(jobs) && (jobs > 0))) {
    console.error('Usage: run-cli.js [--jobs=<n>] [--only=<text>] '
      + '[--library=<index.js>] [--update] <conformance-dir> <command> '
      + '[<arg>...]');
    return 2;
  }

  const { ValueParser, Utf8 } =
    await import(pathToFileURL(resolve(library)).href);
  const decodeValues = ValuesDecoder.forLibrary({ ValueParser, Utf8 });

  const quoted       = QuotedOutput.forLibrary({ ValueParser, Utf8 });
  const sources      = await loadFiles(dir);
  const files        = CaseFile.parseAll(sources, decodeValues)
    .filter((f) => (only === null) || f.path.includes(only));

  if (files.length === 0) {
    console.error(`No conformance cases found under: ${dir}`);
    return 2;
  }

  const start  = hrtime.bigint();
  const runDir = await mkdtemp(join(tmpdir(), 'fabrival-conformance-'));
  let   failed = 0;
  let   total  = 0;

  try {
    const binDir = await makeBinDir(runDir, command);
    const tasks  = [];

    for (const [i, file] of files.entries()) {
      const workDir = join(runDir, `case-${i}`);

      await mkdir(workDir);
      for (const section of file.files) {
        await writeFile(join(workDir, section.name), section.bytes);
      }

      for (const cmd of file.commands) {
        total++;
        tasks.push(async () => {
          const result  = await runCommand(cmd.text, workDir, binDir);
          const problem = problemOf(cmd, result, quoted);
          return { file, cmd, problem, result };
        });
      }
    }

    const results = await runAll(tasks, jobs);

    if (update) {
      await updateFiles(dir, sources, results, quoted);
    } else {
      for (const { file, cmd, problem, result } of results) {
        if (problem !== null) {
          failed++;
          report(file.path, cmd, problem, result, quoted);
        }
      }
    }
  } finally {
    await rm(runDir, { recursive: true, force: true });
  }

  const seconds = Number(hrtime.bigint() - start) / 1e9;
  const passed  = total - failed;

  if (update) {
    console.log(`Ran ${total} command(s) in ${files.length} file(s). (${seconds.toFixed(1)}s)`);
    return 0;
  }

  console.log(`Conformance: ${total} case(s) in ${files.length} file(s); ${passed} passed, ${failed} failed. (${seconds.toFixed(1)}s)`);

  return (failed === 0) ? 0 : 1;
}

exit(await main());
