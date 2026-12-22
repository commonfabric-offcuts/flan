/**
 * Checks the project's copy of Unicode's data files. Usage:
 *
 *     node check-unicode-data.js <data-dir>
 *
 * Every file in the directory must be the one which its `SHA256SUMS` lists,
 * and the version of Unicode in each one's heading must be the one which its
 * `README.md` states (see `UnicodeDataDir`).
 *
 * Exits 0 if all is well, 1 with a report if not, 2 on usage problems.
 */

import { argv, exit } from 'node:process';

import { UnicodeDataDir } from '../unicode/UnicodeDataDir.js';

/**
 * Runs the check.
 *
 * @returns {Promise<number>} The exit status.
 */
async function main() {
  const [dir] = argv.slice(2);

  if (!dir || (argv.length !== 3)) {
    console.error('Usage: node check-unicode-data.js <data-dir>');
    return 2;
  }

  try {
    const { version } = await UnicodeDataDir.load(dir);

    console.log(`Unicode data: every file is as listed, of version ${version}.`);
    return 0;
  } catch (e) {
    console.error(/** @type {Error} */ (e).message);
    console.error(`Unicode data: see \`${dir}/README.md\`.`);
    return 1;
  }
}

exit(await main());
