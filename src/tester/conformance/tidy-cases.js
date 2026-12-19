/**
 * Puts each conformance case's files where the placement rule of
 * `conformance/README.md` has them: beside its case file, in a case directory,
 * or inline in it. A case with none beside it becomes a single file. Usage:
 *
 *     node tidy-cases.js [--check] [--only=<text>] [--library=<index.js>] \
 *         <conformance-dir>
 *
 * `CaseTidier` decides what moves, and `TidyWriter` moves it, if no case it
 * looked at has a problem. "Tidying the cases' files" in
 * `docs/development/building.md` states what the result is held to.
 *
 * With `--check`, it writes nothing, and reports each case which a run
 * without it would change. `--only` restricts the run to case files whose path
 * contains the given text. `--library` names the library's entry point, used
 * to decode `values` sections (default: the built JS tree beside this
 * tooling). `scripts/dev-tidy-conformance` wraps this.
 *
 * Exits 0 if all went well (with `--check`, if there is nothing to change), 1
 * if a case has a problem or cannot be written (or, with `--check`, would
 * change), 2 on usage problems, which include an `--only` that nothing matches.
 */

import { basename, dirname, join, resolve } from 'node:path';
import { argv, exit } from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { CaseTidier } from './CaseTidier.js';
import { TidyWriter } from './TidyWriter.js';
import { ValuesDecoder } from './ValuesDecoder.js';
import { loadFiles } from './loadFiles.js';

/** @typedef {import('./TidyPlan.js').TidyPlan} TidyPlan */

/**
 * @type {string} Where the built JS library's entry point is, relative to
 * this script's place in the built tester tree.
 */
const DEFAULT_LIBRARY =
  join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'flan-js',
    'node_modules', '@this', 'flan', 'index.js');

/**
 * Describes what tidying a case changes.
 *
 * @param {TidyPlan} plan The plan, which changes something.
 * @param {boolean} check Whether the change is only to be reported.
 * @returns {string} The description.
 */
function describeChange(plan, check) {
  const { movedIn, movedOut, tidyPath } = plan;
  const caseFile                        = `\`${basename(tidyPath)}\``;

  if (!plan.moves) {
    return `${check ? 'This belongs' : 'Put'} in a single file, ${caseFile}.`;
  }

  const where = (movedOut.length !== 0) ? 'beside' : 'in';
  const names = [...movedOut, ...movedIn].join(', ');

  return `${check ? 'These belong' : 'Put'} ${where} ${caseFile}: ${names}`;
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
    console.error((only === '')
      ? `No conformance cases to tidy found under: ${dir}`
      : `No case to tidy matches \`--only=${only}\`. (The cases under \`labs/\` are generated, and left alone.)`);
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

  const toChange = plans.filter((plan) => plan.changes);
  const writer   = new TidyWriter(dir);

  for (const [done, plan] of toChange.entries()) {
    if (!check) {
      try {
        writer.carryOut(plan);
      } catch (e) {
        console.error((e instanceof Error) ? e.message : String(e));
        console.error(`Stopped, with ${done} of ${toChange.length} case(s) tidied. Nothing is lost: fix the problem, and run this again.`);
        return 1;
      }
    }

    console.log(`${plan.name}: ${describeChange(plan, check)}`);
  }

  if (toChange.length === 0) {
    console.log(`All ${plans.length} case(s) are tidy.`);
    return 0;
  } else if (check) {
    console.log(`${toChange.length} of ${plans.length} case(s) are not tidy. Run \`scripts/dev-tidy-conformance\`.`);
    return 1;
  }

  const count = (key) => toChange.reduce((n, plan) => n + plan[key].length, 0);

  console.log(`Tidied ${toChange.length} of ${plans.length} case(s): ${count('movedOut')} file(s) moved out, ${count('movedIn')} moved inline.`);
  return 0;
}

exit(await main());
