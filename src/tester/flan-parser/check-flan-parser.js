/**
 * Compares the parser written in Flan, that of `src/examples/flan-parser/`,
 * with the built-in one of a `flan`, by that project's own program, and fails
 * if they do not agree on a text: if they make different ASTs of it, or have
 * different errors. Node-only; `scripts/dev-check-flan-parser` runs it, and
 * `docs/development/building.md` states what it compares.
 *
 * Usage: `node check-flan-parser.js [--files] [--generate] [--seed=<n>]
 * [--count=<n>] [--jobs=<n>] <project-dir> <flan> [<arg>...]`, where
 * `<project-dir>` is the top of this project's source, and `<flan>` and what is
 * after it is the command which runs the `flan`, with no path in it which is
 * relative.
 *
 * Exits 0 if the parsers agree, 1 if they do not, and 2 on usage problems.
 */

import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { argv, exit } from 'node:process';

import { CaseFile } from '../conformance/CaseFile.js';
import { loadFiles } from '../conformance/loadFiles.js';
import { CorpusItem } from '../diff/CorpusItem.js';
import { ParserComparison } from './ParserComparison.js';
import { ParserCorpus } from './ParserCorpus.js';
import { ParserReport } from './ParserReport.js';

/** @typedef {import('./ParserTask.js').ParserTask} ParserTask */

/**
 * @type {ReadonlyArray<string>} The directories which have the `.flan` files to
 * compare the parsers on, but for the conformance suite's.
 */
const FILE_DIRS = Object.freeze(['docs', 'src']);

/**
 * Reads the texts of the repository.
 *
 * @param {string} projectDir The top of the project's source.
 * @returns {Promise<{ files: Array<CorpusItem>, suite: Array<CorpusItem> }>}
 *   The `.flan` files, and the programs of the conformance suite.
 * @throws {Error} Thrown if a case of the suite is malformed.
 */
async function repositoryTexts(projectDir) {
  const files = [];

  for (const dir of FILE_DIRS) {
    const entries = await readdir(join(projectDir, dir),
      { withFileTypes: true, recursive: true });
    const paths   = entries
      .filter((e) => e.isFile() && e.name.endsWith('.flan'))
      .map((e) => join(e.parentPath, e.name)).sort();

    for (const path of paths) {
      files.push(new CorpusItem(
        relative(projectDir, path).split(sep).join('/'),
        CorpusItem.PROGRAM_FORMAT, await readFile(path)));
    }
  }

  // A `values` section holds bytes for a command to read, and not Flan.
  const cases = CaseFile.parseAll(
    await loadFiles(join(projectDir, 'conformance')), () => new Uint8Array(0));

  return { files, suite: ParserCorpus.ofSuite(cases) };
}

/**
 * Reads a whole number from an option.
 *
 * @param {string} arg The option, as written.
 * @returns {number} The number.
 */
function numberIn(arg) {
  const at    = arg.indexOf('=');
  const name  = arg.slice(0, at);
  const value = arg.slice(at + 1);

  if (!/^[0-9]+$/.test(value)) {
    console.error(`Not a whole number for \`${name}\`: ${value}`);
    exit(2);
  }

  return Number(value);
}

const args     = argv.slice(2);
let   doFiles  = false;
let   doMake   = false;
let   seed     = 0;
let   count    = 100;
let   jobs     = availableParallelism();

while (args[0]?.startsWith('--')) {
  const arg = /** @type {string} */ (args.shift());

  if (arg === '--files') {
    doFiles = true;
  } else if (arg === '--generate') {
    doMake = true;
  } else if (arg.startsWith('--seed=')) {
    seed = numberIn(arg);
  } else if (arg.startsWith('--count=')) {
    count = numberIn(arg);
  } else if (arg.startsWith('--jobs=')) {
    jobs = Math.max(1, numberIn(arg));
  } else {
    console.error(`Unknown option: ${arg}`);
    exit(2);
  }
}

const flan       = args.slice(1);
const projectDir = resolve(args[0] ?? '.');

if (flan.length === 0) {
  console.error('Usage: check-flan-parser.js [<option>...] <project-dir> '
    + '<flan> [<arg>...]');
  exit(2);
}

const { files, suite } = await repositoryTexts(projectDir);
const workDir          = await mkdtemp(join(tmpdir(), 'flan-parser-'));
let   failures         = 0;

/**
 * Makes some comparisons, and reports them.
 *
 * @param {string} what What the texts are.
 * @param {string} name A name for the directory of the texts.
 * @param {ReadonlyArray<ParserTask>} tasks The comparisons.
 */
async function check(what, name, tasks) {
  const start   = Date.now();
  const results = await new ParserComparison({
    flan, jobs, projectDir: join(projectDir, 'src/examples/flan-parser'),
    workDir: join(workDir, name)
  }).run(tasks);
  const report  = new ParserReport(results);
  const time    = ((Date.now() - start) / 1000).toFixed(1);

  console.log(`${what} (${time} s)`);
  report.lines().forEach((line) => console.log(line));
  console.log();

  if (results.length !== tasks.length) {
    throw new Error(`Ended early, after ${results.length} of ${tasks.length} `
      + 'comparisons: too many texts stop the parser in Flan.');
  } else if (report.problemCount !== 0) {
    failures++;
  } else if (report.sameCount === 0) {
    throw new Error('Neither parser made an AST of any of the texts.');
  }
}

try {
  if (doFiles) {
    await check(`${files.length} files, each in every form, and ${suite.length} `
      + 'programs of the conformance suite', 'files',
    [...ParserCorpus.tasksInEveryForm(files),
      ...ParserCorpus.tasksByTurns(suite)]);
  }

  if (doMake) {
    const made = ParserCorpus.made([...files, ...suite], seed, count);

    await check(`${made.length} texts made from the seed ${seed}`,
      'made', ParserCorpus.tasksByTurns(made));
  }

  console.log((failures === 0)
    ? 'The parser in Flan and the built-in one agree.'
    : 'The parser in Flan and the built-in one do not agree.');
} catch (e) {
  console.error((e instanceof Error) ? e.message : e);
  failures++;
} finally {
  await rm(workDir, { recursive: true, force: true });
}

exit((failures === 0) ? 0 : 1);
