/**
 * Runs any `fvi` against the conformance cases through a real shell, and
 * reports. Implementation-agnostic: this is the one judge for every `fvi`
 * build, and the harness contract it implements is specified in
 * `conformance/README.md` ("The harness").
 *
 *     node run-cli.js [--jobs=<n>] [--timeout=<seconds>] [--only=<text>] \
 *         [--only-file=<path>] [--xfail-file=<path>] [--xfail-update] \
 *         [--xfail-without=<reason>] [--flan-only] \
 *         [--shell-only] [--library=<index.js>] [--flan=<path>] \
 *         [--flan-system=<dir>] [--update] <conformance-dir> \
 *         [<command> [<arg>...]]
 *
 * `<command>` plus `<arg>`s is how to run `fvi`: the runner puts a wrapper
 * named `fvi` which runs exactly that, and a `quote` wrapper, first on the
 * `PATH` of every command line it runs. Each case gets a fresh temporary
 * working directory holding its file sections and the other files of its case
 * directory, if any, all written from what was loaded; each command line runs
 * as `bash -c` with `set -o pipefail`, in an environment of just `PATH` (the
 * wrappers' directory, then this process's `PATH`) and `HOME` (the working
 * directory); its stdout and stderr are compared bytewise with the case's
 * expectations. `--only` restricts the run to cases whose case file's path
 * contains the given text; `--only-file` reads case file paths or
 * `<path>:<line>` command selectors from a file (one per line, ignoring blank
 * lines and `#` comments); `--xfail-file` reads expected failures from a file
 * (see `ExpectedFailures`), allowing those commands to fail and flagging any
 * that unexpectedly pass as `XPASS` (exit 1); `--xfail-without` leaves out of
 * those the ones with the given reason, for a run in which that reason does not
 * hold; `--flan-only`
 * runs only commands that invoke `flan` (requiring `--flan`, and making
 * `<command>` optional); `--shell-only` restricts it to the command lines
 * outside the shape `CommandLine` recognizes, the ones the in-process run (the
 * unit test `flan/test/conformance.test.js`) skips; `--jobs` sets how many
 * commands run at once (default: `os.availableParallelism()`); `--timeout`
 * sets the per-command timeout in seconds (default: `60`), after which the
 * command's process group is killed and the case fails as timed out. As
 * commands finish, it writes a progress line every ten case files done (see
 * `RunProgress`). `--library` names the library's entry point, used to decode
 * `values` sections and to read `| quote` outputs (default: the built JS tree
 * beside this tooling). `--flan` names the implementation's `flan` (a `.js`
 * file runs under Node), for which the runner puts a `flan` wrapper beside the
 * others; without it, a command that runs `flan` is skipped, and counted as
 * skipped. `--flan-system` names the directory of system Flan modules, of which
 * the working directory of each case in {@link SYSTEM_FLAN_AREA} gets a copy,
 * as `flan-system/` (default: `src/flan-system`, beside the conformance
 * directory's parent's `src/`).
 *
 * With `--update`, instead of judging, the runner rewrites each case file's
 * expectations to what the commands produced, as `conformance/README.md`
 * ("Updating expectations") specifies, through `CaseUpdater`, and reports
 * what it changed and what it kept for review. Review is `git diff`.
 *
 * With `--xfail-update`, the runner writes the `--xfail-file` again from what
 * it observed: a command which passes leaves the list, and one which fails with
 * a diagnostic that something is not supported yet is written with that
 * diagnostic as its reason, whether or not it was listed before. What the run
 * leaves out keeps its entry. Any other failure is reported, and is not added.
 * The file may have conflicts in it, as `git merge` leaves them.
 *
 * Exits 0 if every case passes (or, with `--update`, once the files are
 * written, if it kept no command for review), 1 if any fails (or, with
 * `--update`, if it kept any) or if a file under the conformance directory
 * is not a case's (by its path) or is malformed, 2 on usage problems.
 */

import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { argv, exit, hrtime } from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { CaseFile } from './CaseFile.js';
import { CaseSelector } from './CaseSelector.js';
import { CaseUpdater } from './CaseUpdater.js';
import { CommandLine } from './CommandLine.js';
import { ExpectedFailures } from './ExpectedFailures.js';
import { QuotedOutput } from './QuotedOutput.js';
import { RunProgress } from './RunProgress.js';
import { ShellHarness } from './ShellHarness.js';
import { ValuesDecoder } from './ValuesDecoder.js';
import { loadFiles } from './loadFiles.js';

/** @typedef {import('./CaseFile.js').SourceFile} SourceFile */

/**
 * @type {RegExp} Matcher for a command line that runs `flan`: one of its
 * commands (the first, or one after a `|`, `;`, `&`, `(`, `{`, `!`, a
 * backquote, or a line break, as in `echo 1 | flan -` or `cd d && flan p`),
 * after any environment assignments, is `flan`, or `session flan`.
 */
const FLAN_COMMAND_REGEX =
  /(?:^|[|;&({!`\n])(?:\s*[A-Za-z_]\w*=\S*)*\s*(?:session\s+)?flan(?:\s|$)/;

/**
 * @type {string} The area whose cases run the system Flan modules, and
 * so get a copy of them in their working directories.
 */
const SYSTEM_FLAN_AREA = 'flan/systemFlan/';

/** @type {string} The directory this script is in. */
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

/**
 * @type {string} Where the built JS library's entry point is, relative to
 * this script's place in the built tester tree.
 */
const DEFAULT_LIBRARY =
  join(SCRIPT_DIR, '..', '..', 'flan-js', 'node_modules', '@this',
    'flan', 'index.js');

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
 * @param {object} command The `CommandSection`.
 * @returns {boolean} `true` iff so.
 */
function comparesAsString(command) {
  return command.stdoutIsLiteral && CommandLine.endsInQuote(command.text);
}

/**
 * Checks a command's stdout against its expectation, as bytes or as a
 * string value.
 *
 * @param {object} command The `CommandSection`.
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
 * @param {object} command The `CommandSection`.
 * @param {{ status: ?number, signal?: ?string, stdout: Buffer, stderr: Buffer,
 *   timedOut?: boolean }} result The outcome.
 * @param {{ compare: Function }} quoted The comparer for `| quote` outputs.
 * @param {number} timeoutSeconds Timeout limit in seconds, for reporting.
 * @returns {?{ text: string, unexpected: boolean }} A problem description, or
 *   `null` if it passed.
 */
function problemOf(command, result, quoted, timeoutSeconds) {
  const abnormal = ShellHarness.unexpectedFailureOf(
    command, result, timeoutSeconds);

  if (abnormal !== null) {
    return { text: abnormal, unexpected: true };
  }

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

  return (problems.length === 0)
    ? null
    : { text: problems.join('; '), unexpected: false };
}

/**
 * Prints one failure.
 *
 * @param {string} path The case file path.
 * @param {object} command The `CommandSection`.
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
 * Rewrites the case files from the observed outcomes, and reports. Only case
 * files are written: a case's other files are inputs and references, which an
 * update leaves as they are. A command with no outcome, which the run's options
 * left out, keeps its expectation.
 *
 * @param {string} dir The conformance directory.
 * @param {ReadonlyArray<SourceFile>} sources The files as loaded, for telling
 *   a rewritten text from the original.
 * @param {Array<{ file: object, cmd: object, result: object }>} results The
 *   outcomes, in file and command order.
 * @param {{ contentOf: Function }} quoted The comparer for `| quote` outputs.
 * @returns {Promise<number>} How many commands were kept for review.
 */
async function updateFiles(dir, sources, results, quoted) {
  const originals = new Map(sources.map((s) => [s.path, s.text]));
  const byFile    = new Map();

  for (const { file, cmd, result } of results) {
    if (!byFile.has(file)) {
      byFile.set(file, new Map());
    }
    byFile.get(file).set(cmd, result);
  }

  let filesTouched = 0;
  let changed      = 0;
  let kept         = 0;

  for (const [file, byCommand] of byFile) {
    const observations = file.commands.map((c) => byCommand.get(c) ?? null);
    const update       = CaseUpdater.update(file, observations, quoted);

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

  return kept;
}

async function main() {
  let   jobs         = availableParallelism();
  /** @type {?number} */
  let   timeoutMs    = ShellHarness.DEFAULT_TIMEOUT_MS;
  let   only         = null;
  let   onlyFile     = null;
  let   xfailFile    = null;
  let   xfailWrite   = false;
  /** @type {?string} */
  let   xfailWithout = null;
  let   flanOnly     = false;
  let   shellOnly    = false;
  let   library      = DEFAULT_LIBRARY;
  let   update       = false;
  let   flan         = null;
  let   flanSystem   = null;
  const rest         = [];

  for (const arg of argv.slice(2)) {
    if (rest.length > 0) {
      rest.push(arg);
    } else if (arg.startsWith('--jobs=')) {
      jobs = Number(arg.slice('--jobs='.length));
    } else if (arg.startsWith('--timeout=')) {
      timeoutMs = ShellHarness.parseTimeoutMs(arg.slice('--timeout='.length));
    } else if (arg.startsWith('--only=')) {
      only = arg.slice('--only='.length);
    } else if (arg.startsWith('--only-file=')) {
      onlyFile = arg.slice('--only-file='.length);
    } else if (arg.startsWith('--xfail-file=')) {
      xfailFile = arg.slice('--xfail-file='.length);
    } else if (arg.startsWith('--xfail-without=')) {
      xfailWithout = arg.slice('--xfail-without='.length);
    } else if (arg === '--xfail-update') {
      xfailWrite = true;
    } else if (arg === '--flan-only') {
      flanOnly = true;
    } else if (arg === '--shell-only') {
      shellOnly = true;
    } else if (arg.startsWith('--library=')) {
      library = arg.slice('--library='.length);
    } else if (arg.startsWith('--flan=')) {
      flan = arg.slice('--flan='.length);
    } else if (arg.startsWith('--flan-system=')) {
      flanSystem = arg.slice('--flan-system='.length);
    } else if (arg === '--update') {
      update = true;
    } else {
      rest.push(arg);
    }
  }

  const [dir, ...rawCommand] = rest;
  const command              = (flanOnly && (rawCommand.length === 0))
    ? ['false']
    : rawCommand;

  if (flanOnly && (flan === null)) {
    console.error('`--flan-only` requires `--flan=<path>`.');
  }

  if (xfailWrite
      && ((xfailFile === null) || update || (xfailWithout !== null))) {
    console.error('`--xfail-update` requires `--xfail-file=<path>`, and excludes `--update` and `--xfail-without`.');
    return 2;
  }

  if (!(dir && (command.length > 0) && (!flanOnly || (flan !== null))
      && Number.isInteger(jobs) && (jobs > 0)
      && (timeoutMs !== null))) {
    console.error('Usage: run-cli.js [--jobs=<n>] [--timeout=<seconds>] '
      + '[--only=<text>] [--only-file=<path>] [--xfail-file=<path>] '
      + '[--xfail-update] [--xfail-without=<reason>] '
      + '[--flan-only] [--shell-only] '
      + '[--library=<index.js>] [--flan=<path>] [--flan-system=<dir>] '
      + '[--update] <conformance-dir> '
      + '[<command> [<arg>...]]');
    return 2;
  }

  /** @type {?CaseSelector} */
  let onlySelector = null;

  if (onlyFile !== null) {
    let text;

    try {
      text = await readFile(onlyFile, 'utf8');
    } catch (e) {
      const message = /** @type {Error} */ (e).message;

      console.error(`Cannot read \`--only-file\` ${onlyFile}: ${message}`);
      return 2;
    }

    const parsed = CaseSelector.parse(text);

    if (parsed.error !== null) {
      console.error(`Invalid \`--only-file\` ${onlyFile}: ${parsed.error}`);
      return 2;
    }

    onlySelector = parsed.selector;
  }

  /** @type {?ExpectedFailures} */
  let expectedFailures = null;

  if (xfailFile !== null) {
    let text;

    try {
      text = await readFile(xfailFile, 'utf8');
    } catch (e) {
      const message = /** @type {Error} */ (e).message;

      console.error(`Cannot read \`--xfail-file\` ${xfailFile}: ${message}`);
      return 2;
    }

    try {
      expectedFailures =
        ExpectedFailures.parse(text, { withConflicts: xfailWrite });
    } catch (e) {
      const message = /** @type {Error} */ (e).message;

      console.error(`Invalid \`--xfail-file\` ${xfailFile}: ${message}`);
      return 2;
    }
  }

  const { Fval1Parser, Utf8 } =
    await import(pathToFileURL(resolve(library)).href);
  const decodeValues = ValuesDecoder.forLibrary({ Fval1Parser, Utf8 });

  const quoted       = QuotedOutput.forLibrary({ Fval1Parser, Utf8 });
  const sources      = await loadFiles(dir);
  let   allFiles;

  try {
    allFiles = CaseFile.parseAll(sources, decodeValues);
  } catch (e) {
    if (!(e instanceof Error)) {
      throw e;
    }

    console.error(e.message);
    return 1;
  }

  if (onlySelector !== null) {
    const err = onlySelector.validateAgainst(allFiles, '--only-file');

    if (err !== null) {
      console.error(err);
      return 2;
    }
  }

  if ((expectedFailures !== null) && !xfailWrite) {
    const unknown = expectedFailures.unknownIn(allFiles);

    if (unknown !== null) {
      console.error(`Unknown conformance command in \`--xfail-file\`: ${unknown}`);
      console.error('(`--xfail-update` writes the file again.)');
      return 2;
    }
  }

  const selects = (file, cmd) =>
    (!shellOnly || (CommandLine.recognize(cmd.text, file) === null))
    && (!flanOnly || FLAN_COMMAND_REGEX.test(cmd.text))
    && ((onlySelector === null)
      || onlySelector.matchesCommand(file.path, cmd.line));
  const files   = allFiles
    .filter((f) => (only === null) || f.path.includes(only))
    .filter((f) => (onlySelector === null) || onlySelector.matchesFile(f.path))
    .filter((f) => f.commands.some((cmd) => selects(f, cmd)));

  if (files.length === 0) {
    console.error(`No conformance cases found under: ${dir}`);
    return 2;
  }

  const systemDir = flanSystem ?? resolve(dir, '..', 'src', 'flan-system');
  const start     = hrtime.bigint();
  const runDir    = await mkdtemp(join(tmpdir(), 'flan-conformance-'));
  let   failed      = 0;
  let   xfailed     = 0;
  let   xpassed     = 0;
  let   kept        = 0;
  let   total       = 0;
  let   skippedFlan = 0;

  try {
    const harness  = await ShellHarness.make(runDir, command,
      (flan === null) ? null : ShellHarness.commandOfPath(flan));
    const tasks    = [];
    const progress = new RunProgress(files.length);

    for (const [i, file] of files.entries()) {
      const workDir = join(runDir, `case-${i}`);

      await mkdir(workDir);
      if (file.path.startsWith(SYSTEM_FLAN_AREA)) {
        await cp(systemDir, join(workDir, 'flan-system'), { recursive: true });
      }
      for (const section of file.files) {
        await writeFile(join(workDir, section.name), section.bytes);
      }

      let left = 0;

      for (const cmd of file.commands.filter((c) => selects(file, c))) {
        if ((flan === null) && FLAN_COMMAND_REGEX.test(cmd.text)) {
          skippedFlan++;
          continue;
        }

        total++;
        left++;
        tasks.push(async () => {
          const result  = await harness.run(cmd.text, workDir, timeoutMs);

          // An update does not judge: the expectation as written is about
          // to be replaced, and need not even be readable (a new case's is
          // typically empty). A timed-out command keeps its expectation and is
          // reported by `CaseUpdater`, like any command that did not exit
          // normally.
          const problem = update
            ? null
            : problemOf(cmd, result, quoted, timeoutMs / 1000);

          left--;
          if (left === 0) {
            progress.fileDone();
          }

          return { file, cmd, problem, result };
        });
      }

      if (left === 0) {
        progress.fileDone();
      }
    }

    const results = await ShellHarness.runAll(tasks, jobs);

    if (update) {
      kept = await updateFiles(dir, sources, results, quoted);
    } else {
      /** @type {Map<object, string>} */
      const ids = new Map();
      // The reason to list each command which was run with, or `null` not to.
      const newReasons = new Map();

      for (const { commands } of files) {
        for (const [i, id] of ExpectedFailures.idsOf(commands).entries()) {
          ids.set(commands[i], id);
        }
      }

      for (const { file, cmd, problem, result } of results) {
        const id          = /** @type {string} */ (ids.get(cmd));
        const name        = `${file.path} ${id}`;
        const rawListed   = expectedFailures?.reasonFor(file.path, id) ?? null;
        const omitted     = (xfailWithout !== null)
          && (rawListed === xfailWithout);
        const listed      = omitted ? null : rawListed;
        const observed    = (problem !== null)
          ? ShellHarness.unsupportedReasonOf(cmd, result)
          : null;
        const xfailReason = (xfailWrite && (problem !== null))
          ? (observed ?? listed)
          : listed;

        newReasons.set(name, (problem === null) ? null : listed);

        if (problem !== null) {
          if ((xfailReason !== null)
            && !problem.unexpected
            && ShellHarness.isExpectedUnsupportedFailure(cmd, result)) {
            xfailed++;
            newReasons.set(name, xfailReason);
          } else if (omitted
            && !problem.unexpected
            && (observed !== null)
            && (observed !== xfailWithout)) {
            // Unblocking `xfailWithout` (such as `fvi` in `flan < <(fvi ...)`)
            // let the command reach another unsupported feature of its own.
            xfailed++;
          } else {
            failed++;
            const label = (xfailReason !== null)
              ? `${problem.text} (xfail does not mask ${problem.unexpected ? 'abnormal' : 'non-unsupported'} failure: ${xfailReason})`
              : problem.text;
            report(file.path, cmd, label, result, quoted);
          }
        } else if ((xfailReason !== null) && !xfailWrite) {
          xpassed++;
          console.log([
            `XPASS ${file.path}:${cmd.line}`,
            `  reason:  ${xfailReason}`,
            `  command: ${cmd.text}`
          ].join('\n'));
        }
      }

      if (xfailWrite && (xfailFile !== null) && (expectedFailures !== null)) {
        const list = expectedFailures;

        await writeFile(xfailFile, list.rewrite(allFiles, (path, id) => {
          const reason = newReasons.get(`${path} ${id}`);
          return (reason === undefined) ? list.reasonFor(path, id) : reason;
        }));
        console.log(`Wrote ${xfailFile}. Review it with \`git diff\`.`);
      }
    }
  } finally {
    await rm(runDir, { recursive: true, force: true });
  }

  const seconds = Number(hrtime.bigint() - start) / 1e9;
  const passed  = total - failed - xfailed - xpassed;

  if (update) {
    console.log(`Ran ${total} command(s) in ${files.length} file(s). (${seconds.toFixed(1)}s)`);

    // A command kept for review is a case which does not pass, and whose
    // expectation the update left as it was.
    return ((failed === 0) && (kept === 0)) ? 0 : 1;
  }

  if (expectedFailures !== null) {
    console.log(
      `Conformance: ${total} case(s) in ${files.length} file(s); `
      + `${passed} passed, ${xfailed} expected-fail, ${failed} failed, `
      + `${xpassed} unexpected-pass. (${seconds.toFixed(1)}s)`);
  } else {
    console.log(`Conformance: ${total} case(s) in ${files.length} file(s); ${passed} passed, ${failed} failed. (${seconds.toFixed(1)}s)`);
  }

  if (skippedFlan !== 0) {
    console.log(`Skipped ${skippedFlan} \`flan\` command(s): no \`--flan\` given.`);
  }

  return ((failed === 0) && (xpassed === 0)) ? 0 : 1;
}

exit(await main());
