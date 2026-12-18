/**
 * Lists the conformance suite's case files on stdout, as absolute paths, one
 * per line, for a tool which is not in JavaScript: `CaseFile` is what tells
 * them from the other files there, the `.txt` files of case directories
 * included. Usage:
 *
 *     node list-case-files.js <conformance-dir>
 *
 * Exits 0 if it listed any, 1 if there are none, 2 on usage problems.
 */

import { resolve } from 'node:path';
import { argv, exit } from 'node:process';

import { CaseFile } from './CaseFile.js';
import { loadFiles } from './loadFiles.js';

const args = argv.slice(2);

if (args.length !== 1) {
  console.error('Usage: node list-case-files.js <conformance-dir>');
  exit(2);
}

const [dir] = args;
const paths = (await loadFiles(dir))
  .map(({ path }) => path)
  .filter((path) => CaseFile.isCaseFile(path));

if (paths.length === 0) {
  console.error('No case files found.');
  exit(1);
}

for (const path of paths) {
  console.log(resolve(dir, path));
}
