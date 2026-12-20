/**
 * Runs the command examples in the project's Markdown files, and in the doc
 * comments which the reference is made from, against an `fvi`, and reports
 * where one shows something other than what the commands do. Usage:
 *
 *     node check-examples.js [--jobs=<n>] [--only=<text>] [--flan=<path>] \
 *         <project-dir> <command> [<arg>...]
 *
 * The examples are as `CommandExampleBlock` reads them, from every Markdown
 * file in the project (see `DocFiles`), and from every doc of the system Flan
 * modules and the skeletons (see `ProjectReader`, which needs the built JS
 * tree), and from the entries of the manual's catalog of runtime errors, made
 * from the code (see `ErrorCatalog`), each reported at the line of
 * `ProblemDocs.js` where its problem's docs begin;
 * `docs/development/building.md` ("Command examples") states how a page writes
 * one, and how it marks a block to skip.
 * `<command>` plus `<arg>`s is how to run `fvi`, as for the conformance
 * runner, whose harness (`ShellHarness`) this uses: `fvi` and `quote` (and
 * `flan`, which `--flan` names, a `.js` file running under Node) first on
 * the `PATH`, an environment of just `PATH` and `HOME`, and `bash -c`.
 *
 * Each example block runs as one shell script, in a fresh empty working
 * directory (also `HOME`) with stdin empty, its commands in order, so that a
 * later command sees an earlier one's effects (`$?` included). We compare
 * each command's stdout and stderr together, as a terminal would show them,
 * with the lines the page shows (see `CommandExample.matches()`). `pipefail`
 * is off, as in an ordinary shell. We check an exit status only where the
 * page shows it, as with `echo $?`. `--only` restricts the run to files whose
 * path contains the given text; `--jobs` sets how many blocks run at once
 * (default 8).
 *
 * An interactive session (see `CommandExample`) runs in a pseudo-terminal,
 * which `run-session.py` makes: Node has no way to make one by itself. It types
 * the page's entries into `flan`, and writes the transcript we compare.
 *
 * Likewise, each example file under `docs/` (see `DocFiles.examplePaths()`)
 * must be one `fvi` takes: a value (`.fval`) must read as FVAL1, a whole
 * file, and a program (`.flan`) must run, its value written in `debug` form,
 * which writes any value. Each runs as one command line, under the same
 * harness, and we check only that it succeeds. `--only` applies to these
 * paths too.
 *
 * Exits 0 if every example run matches and every example file is taken, 1
 * if any is not (or a page is malformed), 2 on usage problems.
 */

import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { argv, exit, hrtime } from 'node:process';
import { fileURLToPath } from 'node:url';

import { ShellHarness } from '../conformance/ShellHarness.js';
import { DocCommentFile } from '../reference/DocCommentFile.js';
import { ProjectReader } from '../reference/ProjectReader.js';
import { ErrorCatalog } from '../site/ErrorCatalog.js';
import { ErrorCatalogReader } from '../site/ErrorCatalogReader.js';
import { CommandExampleBlock } from './CommandExampleBlock.js';
import { DocFiles } from './DocFiles.js';
import { MarkdownDoc } from './MarkdownDoc.js';

/**
 * @type {string} What the script writes after each command, and again after
 * the command's status, to separate them: an ASCII record separator, which no
 * example's output holds.
 */
const SEPARATOR = '\x1e';

/** @type {string} The path of the script which runs an interactive session. */
const RUN_SESSION =
  fileURLToPath(new URL('./run-session.py', import.meta.url));

/**
 * Makes the shell command which runs an example.
 *
 * @param {import('./CommandExample.js').CommandExample} example The example.
 * @returns {string} The command.
 */
function commandOf(example) {
  if (example.entries === null) {
    return example.text;
  }

  const words = ['python3', RUN_SESSION, JSON.stringify(example.entries)]
    .map(ShellHarness.shellQuote);

  return `${words.join(' ')} ${example.text}`;
}

/**
 * Makes the shell script which runs an example block: stderr joined to
 * stdout, then each command followed by the separator, the command's status
 * (kept as `$?` for the next one), and the separator again.
 *
 * @param {CommandExampleBlock} block The block.
 * @returns {string} The script.
 */
function scriptOf(block) {
  const lines = ['set +o pipefail', 'exec 2>&1'];

  for (const example of block.examples) {
    lines.push(commandOf(example));
    lines.push('__exampleStatus=$?; printf \'\\036%s\\036\' "${__exampleStatus}"; (exit "${__exampleStatus}")');
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Renders text for the report, with any escape characters shown as `^[`.
 *
 * @param {string} text The text.
 * @returns {string} The rendering, indented.
 */
function show(text) {
  return text
    .split('\x1b')
    .join('^[')
    .replace(/\n$/, '')
    .replace(/^/gm, '      ');
}

/**
 * Runs one example block, and reports each example whose output differs.
 *
 * @param {ShellHarness} harness The harness.
 * @param {string} workDir The working directory.
 * @param {CommandExampleBlock} block The block.
 * @returns {Promise<number>} How many examples failed.
 */
async function runBlock(harness, workDir, block) {
  await mkdir(workDir);

  const result  = await harness.run(scriptOf(block), workDir);
  const outputs = result.stdout.toString('utf8').split(SEPARATOR);
  let   failed  = 0;

  for (const [i, example] of block.examples.entries()) {
    const actual = outputs[i * 2] ?? '';
    const status = outputs[(i * 2) + 1];

    // The transcript of a session which failed ends with a line saying how,
    // which an elision would match.
    const sessionFailed = (example.entries !== null) && (status !== '0');

    if (example.matches(actual) && !sessionFailed) {
      continue;
    }

    failed++;
    console.log([
      `FAIL ${block.path}:${example.lineOfMismatch(actual)}`,
      `  command: ${example.text.replace(/\n/g, '\n           ')}`,
      `  expected:\n${show(example.output.join('\n'))}`,
      `  actual:\n${show(actual)}`
    ].join('\n'));
  }

  return failed;
}

/**
 * Makes the command line which checks an example file (see the header).
 *
 * @param {string} path The file's absolute path.
 * @returns {string} The command line.
 */
function exampleFileCommand(path) {
  const quoted = ShellHarness.shellQuote(path);

  return path.endsWith('.flan')
    ? `fvi --no-read --load-from=${quoted} --write-format=debug >/dev/null`
    : `fvi --read-format=fval1:whole-file --read-from=${quoted} >/dev/null`;
}

/**
 * Checks one example file, and reports it if `fvi` does not take it.
 *
 * @param {ShellHarness} harness The harness.
 * @param {string} workDir The working directory.
 * @param {string} projectDir The project directory.
 * @param {string} path The file's path, relative to the project directory.
 * @returns {Promise<number>} 1 if the check failed, 0 if not.
 */
async function runExampleFile(harness, workDir, projectDir, path) {
  await mkdir(workDir);

  const command = exampleFileCommand(resolve(projectDir, path));
  const result  = await harness.run(command, workDir);

  if (result.status === 0) {
    return 0;
  }

  console.log([
    `FAIL ${path}`,
    `  command: ${command}`,
    `  status: ${result.status}`,
    `  output:\n${show(result.stderr.toString('utf8'))}`
  ].join('\n'));

  return 1;
}

/**
 * Runs the check.
 *
 * @returns {Promise<number>} The exit status.
 */
async function main() {
  let   jobs = 8;
  let   only = null;
  let   flan = null;
  const rest = [];

  for (const arg of argv.slice(2)) {
    if (rest.length > 0) {
      rest.push(arg);
    } else if (arg.startsWith('--jobs=')) {
      jobs = Number(arg.slice('--jobs='.length));
    } else if (arg.startsWith('--only=')) {
      only = arg.slice('--only='.length);
    } else if (arg.startsWith('--flan=')) {
      flan = arg.slice('--flan='.length);
    } else {
      rest.push(arg);
    }
  }

  const [projectDir, ...command] = rest;

  if (!(projectDir && (command.length > 0)
      && Number.isInteger(jobs) && (jobs > 0))) {
    console.error('Usage: check-examples.js [--jobs=<n>] [--only=<text>] '
      + '[--flan=<path>] <project-dir> <command> [<arg>...]');
    return 2;
  }

  const namespaces = await ProjectReader.readElseNull(projectDir);

  // The entries of the error catalog, each at the line of `ProblemDocs.js`
  // where its problem's docs begin.
  const catalog = await ErrorCatalogReader.read(projectDir);

  const docs = [
    ...await DocFiles.load(projectDir),
    ...DocCommentFile.allDocs(namespaces ?? []),
    ...catalog.entries.map(({ line, text }) => new MarkdownDoc(
      ErrorCatalog.SOURCE, `${'\n'.repeat(Math.max(0, line - 1))}${text}`))
  ].filter((doc) => (only === null) || doc.path.includes(only));

  const files = (await DocFiles.examplePaths(projectDir))
    .filter((path) => (only === null) || path.includes(only));

  const blocks    = [];
  let   malformed = 0;

  for (const doc of docs) {
    try {
      blocks.push(...CommandExampleBlock.allIn(doc));
    } catch (e) {
      malformed++;
      console.log(`FAIL ${(e instanceof Error) ? e.message : String(e)}`);
    }
  }

  if (namespaces === null) {
    console.log('FAIL The examples in the doc comments of system Flan were not run: see the problems which `check-reference.js` reports.');
  }

  const toRun       = blocks.filter((b) => b.skipReason === null);
  const skipped     = blocks.filter((b) => b.skipReason !== null);
  const count       = (bs) => bs.reduce((n, b) => n + b.examples.length, 0);
  const start       = hrtime.bigint();
  const runDir      = await mkdtemp(join(tmpdir(), 'flan-examples-'));
  let   failed      = 0;
  let   filesFailed = 0;

  try {
    const harness   = await ShellHarness.make(runDir, command,
      (flan === null) ? null : ShellHarness.commandOfPath(flan));
    const tasks     = toRun.map((block, i) =>
      () => runBlock(harness, join(runDir, `block-${i}`), block));
    const fileTasks = files.map((path, i) =>
      () => runExampleFile(harness, join(runDir, `file-${i}`), projectDir,
        path));
    const results   =
      await ShellHarness.runAll([...tasks, ...fileTasks], jobs);

    for (const n of results.slice(0, tasks.length)) {
      failed += n;
    }

    for (const n of results.slice(tasks.length)) {
      filesFailed += n;
    }
  } finally {
    await rm(runDir, { recursive: true, force: true });
  }

  const seconds = Number(hrtime.bigint() - start) / 1e9;
  const ran     = count(toRun);

  console.log(`Examples: ${ran + count(skipped)} in ${blocks.length} block(s); ran ${ran}: ${ran - failed} passed, ${failed} failed; skipped ${count(skipped)} in ${skipped.length} marked block(s).${malformed ? ` ${malformed} malformed page(s).` : ''} (${seconds.toFixed(1)}s)`);
  console.log(`Example files: ${files.length}; ${files.length - filesFailed} taken, ${filesFailed} failed.`);

  return ((failed === 0) && (filesFailed === 0) && (malformed === 0)
      && (namespaces !== null))
    ? 0
    : 1;
}

exit(await main());
