/**
 * Writes, or checks, the reference, `docs/reference/`, which is generated
 * from the doc comments of the system Flan modules. Usage:
 *
 *     node generate-reference.js [--check] <project-dir>
 *
 * There is a page for each import source and each of its built-in classes, and
 * an index. We read the project into the reference's model (see
 * `ProjectReader`, which needs the built JS tree), and then render it (see
 * `ReferenceRenderer`).
 *
 * Without `--check`, we write each file which differs, and remove each file of
 * the directory which is not one of them. With `--check`, we write nothing,
 * and report each file which is out of date, missing, or left over.
 *
 * Exits 0 if all is well, 1 if `--check` finds a file which is not as it
 * should be, or if a module is not documented as the reference needs, or if a
 * skeleton does not declare just what is built in, 2 on usage problems.
 */

import { argv, exit, stderr } from 'node:process';

import { ProjectReader } from './ProjectReader.js';
import { ReferenceFiles } from './ReferenceFiles.js';
import { ReferenceProblems } from './ReferenceProblems.js';
import { ReferenceRenderer } from './ReferenceRenderer.js';

/**
 * Runs the tool.
 *
 * @param {Array<string>} args The command-line arguments.
 * @returns {Promise<number>} The exit status.
 */
async function main(args) {
  const check = (args[0] === '--check');
  const rest  = check ? args.slice(1) : args;

  if (rest.length !== 1) {
    stderr.write(
      'Usage: node generate-reference.js [--check] <project-dir>\n');
    return 2;
  }

  const [projectDir] = rest;
  let   namespaces;

  try {
    namespaces = await ProjectReader.read(projectDir);
  } catch (e) {
    if (!(e instanceof ReferenceProblems)) {
      throw e;
    }

    for (const problem of e.problems) {
      console.log(`FAIL ${problem}`);
    }

    return 1;
  }

  const files = new ReferenceFiles(projectDir, ReferenceRenderer.DIR,
    new ReferenceRenderer(namespaces).render());

  if (!check) {
    files.write();
    return 0;
  }

  const stale = files.problems();

  for (const { path, problem } of stale) {
    console.log(`FAIL \`${path}\`: ${problem}. The reference is generated from `
      + 'the doc comments in `src/flan-system/`. Regenerate it with '
      + '`scripts/dev-lint --docs --fix` (after `scripts/dev-build --js`).');
  }

  if (stale.length === 0) {
    console.log('Reference: up to date.');
  }

  return (stale.length === 0) ? 0 : 1;
}

exit(await main(argv.slice(2)));
