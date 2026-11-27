/**
 * Runs the command examples in the project's Markdown files against an
 * `fvi`, and reports where a page shows something other than what the
 * commands do. Usage:
 *
 *     node check-examples.js [--jobs=<n>] [--only=<text>] [--flan=<path>] \
 *         <project-dir> <command> [<arg>...]
 *
 * The examples are as `CommandExampleBlock` reads them, from every Markdown
 * file in the project (see `DocFiles`); `docs/development/building.md`
 * ("Command examples") states how a page writes one, and how it marks a
 * block to skip.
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
 * Exits 0 if every example run matches, 1 if any does not (or a page is
 * malformed), 2 on usage problems.
 */

import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { argv, exit, hrtime } from 'node:process';

import { ShellHarness } from '../conformance/ShellHarness.js';
import { CommandExampleBlock } from './CommandExampleBlock.js';
import { DocFiles } from './DocFiles.js';

/**
 * @type {string} What the script writes after each command, to separate
 * the commands' outputs: an ASCII record separator, which no example's
 * output holds.
 */
const SEPARATOR = '\x1e';

/**
 * Makes the shell script which runs an example block: stderr joined to
 * stdout, then each command followed by the separator, with the command's
 * status kept as `$?` for the next one.
 *
 * @param {CommandExampleBlock} block The block.
 * @returns {string} The script.
 */
function scriptOf(block) {
  const lines = ['set +o pipefail', 'exec 2>&1'];

  for (const example of block.examples) {
    lines.push(example.text);
    lines.push('__exampleStatus=$?; printf \'\\036\'; (exit "${__exampleStatus}")');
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
    const actual = outputs[i] ?? '';

    if (example.matches(actual)) {
      continue;
    }

    failed++;
    console.log([
      `FAIL ${block.path}:${example.line}`,
      `  command: ${example.text.replace(/\n/g, '\n           ')}`,
      `  expected:\n${show(example.output.join('\n'))}`,
      `  actual:\n${show(actual)}`
    ].join('\n'));
  }

  return failed;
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

  const docs = (await DocFiles.load(projectDir))
    .filter((doc) => (only === null) || doc.path.includes(only));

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

  const toRun   = blocks.filter((b) => b.skipReason === null);
  const skipped = blocks.filter((b) => b.skipReason !== null);
  const count   = (bs) => bs.reduce((n, b) => n + b.examples.length, 0);
  const start   = hrtime.bigint();
  const runDir  = await mkdtemp(join(tmpdir(), 'fabrival-examples-'));
  let   failed  = 0;

  try {
    const harness = await ShellHarness.make(runDir, command,
      (flan === null) ? null : ShellHarness.commandOfPath(flan));
    const tasks   = toRun.map((block, i) =>
      () => runBlock(harness, join(runDir, `block-${i}`), block));

    for (const n of await ShellHarness.runAll(tasks, jobs)) {
      failed += n;
    }
  } finally {
    await rm(runDir, { recursive: true, force: true });
  }

  const seconds = Number(hrtime.bigint() - start) / 1e9;
  const ran     = count(toRun);

  console.log(`Examples: ${ran + count(skipped)} in ${blocks.length} block(s); ran ${ran}: ${ran - failed} passed, ${failed} failed; skipped ${count(skipped)} in ${skipped.length} marked block(s).${malformed ? ` ${malformed} malformed page(s).` : ''} (${seconds.toFixed(1)}s)`);

  return ((failed === 0) && (malformed === 0)) ? 0 : 1;
}

exit(await main());
