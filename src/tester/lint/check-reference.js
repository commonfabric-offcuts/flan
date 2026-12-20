/**
 * Checks that the reference can be made from the doc comments of the system
 * Flan modules and of the skeletons, and that each skeleton declares just what
 * is built in. Usage:
 *
 *     node check-reference.js <project-dir>
 *
 * We read the project into the reference's model, whose reading makes the
 * checks (see `ProjectReader`, which needs the built JS tree). The links in the
 * doc comments and the examples there are for `check-links.js` and
 * `check-examples.js`.
 *
 * Exits 0 if all is well, 1 with a report if not, 2 on usage problems.
 */

import { argv, exit } from 'node:process';

import { ProjectReader } from '../reference/ProjectReader.js';
import { ReferenceProblems } from '../reference/ReferenceProblems.js';

/**
 * Runs the check.
 *
 * @returns {Promise<number>} The exit status.
 */
async function main() {
  const projectDir = argv[2];

  if (!projectDir || (argv.length !== 3)) {
    console.error('Usage: node check-reference.js <project-dir>');
    return 2;
  }

  try {
    const namespaces = await ProjectReader.read(projectDir);
    const classes    = namespaces.flatMap((ns) => ns.classes);

    console.log(`Reference: ${namespaces.length} namespace(s) and ${classes.length} class(es); 0 problem(s).`);

    return 0;
  } catch (e) {
    if (!(e instanceof ReferenceProblems)) {
      throw e;
    }

    for (const problem of e.problems) {
      console.log(`FAIL ${problem}`);
    }

    return 1;
  }
}

exit(await main());
