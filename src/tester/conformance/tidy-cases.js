/**
 * Puts each conformance case's files where the placement rule of
 * `conformance/README.md` has them: in its case directory, or inline in its
 * case file. Usage:
 *
 *     node tidy-cases.js [--check] [--only=<text>] [--library=<index.js>] \
 *         <conformance-dir>
 *
 * `CaseTidier` decides what moves, and checks that each case it changes keeps
 * the same files, byte for byte, and the same commands and expectations. This
 * script writes the result. It writes nothing at all if any case it looked at
 * has a problem. The cases under `labs/` are left alone. A second run changes
 * nothing.
 *
 * With `--check`, it writes nothing, and reports each case which a run
 * without it would change. `--only` restricts the run to case files whose path
 * contains the given text. `--library` names the library's entry point, used
 * to decode `values` sections (default: the built JS tree beside this
 * tooling). `scripts/dev-tidy-conformance` wraps this.
 *
 * Exits 0 if all went well (with `--check`, if there is nothing to change), 1
 * if a case has a problem (or, with `--check`, would change), 2 on usage
 * problems.
 */

import { mkdir, readdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { argv, exit } from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { CaseTidier } from './CaseTidier.js';
import { TidyPlan } from './TidyPlan.js';
import { ValuesDecoder } from './ValuesDecoder.js';
import { loadFiles } from './loadFiles.js';

/**
 * @type {string} Where the built JS library's entry point is, relative to
 * this script's place in the built tester tree.
 */
const DEFAULT_LIBRARY =
  join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'flan-js',
    'node_modules', '@this', 'flan', 'index.js');

/**
 * Carries out a plan. The case directory's new files are written before the
 * case file which gives them up, and the files which move into the case file
 * are removed after it is written, so that a run which is cut short loses
 * nothing.
 *
 * @param {string} dir The conformance directory.
 * @param {TidyPlan} plan The plan.
 */
async function carryOut(dir, plan) {
  const caseDir = join(dir, TidyPlan.directoryOf(plan.path));

  if (plan.movedOut.length !== 0) {
    await mkdir(caseDir, { recursive: true });
  }

  for (const { path, text } of plan.filesToWrite) {
    await writeFile(join(dir, path), text);
  }

  for (const path of plan.pathsToRemove) {
    await rm(join(dir, path));
  }

  if ((plan.movedIn.length !== 0) && ((await readdir(caseDir)).length === 0)) {
    await rmdir(caseDir);
  }
}

/**
 * Main entry point.
 *
 * @returns {Promise<number>} Exit status.
 */
async function main() {
  let   check   = false;
  let   only    = '';
  let   library = DEFAULT_LIBRARY;
  const rest    = [];

  for (const arg of argv.slice(2)) {
    if (arg === '--check') {
      check = true;
    } else if (arg.startsWith('--only=')) {
      only = arg.slice('--only='.length);
    } else if (arg.startsWith('--library=')) {
      library = arg.slice('--library='.length);
    } else {
      rest.push(arg);
    }
  }

  const [dir] = rest;

  if ((rest.length !== 1) || dir.startsWith('-')) {
    console.error('Usage: node tidy-cases.js [--check] [--only=<text>] [--library=<index.js>] <conformance-dir>');
    return 2;
  }

  const { Fval1Parser, Utf8 } =
    await import(pathToFileURL(resolve(library)).href);
  const decodeValues = ValuesDecoder.forLibrary({ Fval1Parser, Utf8 });
  const plans        =
    CaseTidier.planAll(await loadFiles(dir), decodeValues, only);

  if (plans.length === 0) {
    console.error(`No conformance cases to tidy found under: ${dir}`);
    return 2;
  }

  const problems = plans.filter((plan) => plan.problem !== null);

  if (problems.length !== 0) {
    for (const { problem } of problems) {
      console.error(problem);
    }

    console.error(`${problems.length} case(s) with problems; nothing changed.`);
    return 1;
  }

  const toMove = plans.filter((plan) => plan.moves);

  for (const plan of toMove) {
    const names  = [...plan.movedOut, ...plan.movedIn];
    const where  = (plan.movedOut.length !== 0)
      ? `in \`${TidyPlan.directoryOf(plan.path)}/\``
      : 'inline';

    if (!check) {
      await carryOut(dir, plan);
    }

    console.log(`${plan.path}: ${check ? 'These belong' : 'Put'} ${where}: ${names.join(', ')}`);
  }

  if (toMove.length === 0) {
    console.log(`All ${plans.length} case(s) are tidy.`);
    return 0;
  } else if (check) {
    console.log(`${toMove.length} of ${plans.length} case(s) are not tidy. Run \`scripts/dev-tidy-conformance\`.`);
    return 1;
  }

  const count = (key) => toMove.reduce((n, plan) => n + plan[key].length, 0);

  console.log(`Tidied ${toMove.length} of ${plans.length} case(s): ${count('movedOut')} file(s) moved out, ${count('movedIn')} moved inline.`);
  return 0;
}

exit(await main());
