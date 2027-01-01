/**
 * Checks the paths of docs which the project's files name in plain text, such
 * as a comment's `docs/development/building.md`. Usage:
 *
 *     node check-doc-paths.js <project-dir>
 *
 * Each path which begins with `docs/`, in any tracked file (see
 * `DocPathMention`), must be that of a file or a directory which exists,
 * relative to the project directory or to the file's own. These are not
 * checked:
 *
 * * `archive/`, whose files name those of another project.
 * * `CHANGELOG.md`, a historical record, which keeps the paths of its releases.
 * * The unit tests of the test tooling, whose paths are mostly made up.
 * * The docs of the `labs` project which this one's docs refer to by path,
 *   listed here.
 *
 * Links are the concern of `check-links.js`, which checks their anchors too.
 *
 * Exits 0 if all is well, 1 with a report if not, 2 on usage problems.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { argv, exit } from 'node:process';

import { DocPathMention } from './DocPathMention.js';

/** @type {RegExp} Matcher for the path of a file which is not checked. */
const SKIPPED_REGEX = /^(?:archive\/|CHANGELOG\.md$|src\/tester\/test\/)/;

/** @type {Set<string>} The paths which are those of docs in `labs`. */
const LABS_PATHS = new Set([
  'docs/development/DEVELOPMENT.md',
  'docs/development/automated-gates.md',
  'docs/development/code-comment-style.md'
]);

/**
 * Lists the files which Git tracks.
 *
 * @param {string} projectDir The project directory.
 * @returns {?Array<string>} Their paths, relative to the project directory, or
 *   `null` if it is not a Git checkout.
 * @throws {Error} Thrown if it is one, and Git cannot list its files.
 */
function trackedFiles(projectDir) {
  if (!existsSync(join(projectDir, '.git'))) {
    return null;
  }

  return execFileSync('git', ['-C', projectDir, 'ls-files', '-z'],
    { encoding: 'utf-8', maxBuffer: 2 ** 26, stdio: ['ignore', 'pipe', 'inherit'] })
    .split('\0')
    .filter((path) => path !== '');
}

/**
 * Runs the check.
 *
 * @returns {number} The exit status.
 */
function main() {
  const projectDir = argv[2];

  if (!projectDir || (argv.length !== 3)) {
    console.error('Usage: node check-doc-paths.js <project-dir>');
    return 2;
  }

  const tracked = trackedFiles(projectDir);

  if (tracked === null) {
    console.log('Paths of docs: not a Git checkout, so not checked.');
    return 0;
  }

  // A tracked file may be gone from the working tree, or be a link to a
  // directory.
  const files    = tracked.filter((path) => !SKIPPED_REGEX.test(path));
  let   checked  = 0;
  let   problems = 0;

  for (const file of files) {
    let text;

    try {
      text = readFileSync(join(projectDir, file), 'utf-8');
    } catch {
      continue;
    }

    for (const mention of DocPathMention.allIn(text)) {
      checked++;

      // As a `README.md` may write it, a path is from the file's directory.
      if (!LABS_PATHS.has(mention.path)
          && !existsSync(join(projectDir, mention.path))
          && !existsSync(join(projectDir, dirname(file), mention.path))) {
        problems++;
        console.log(`FAIL ${file}:${mention.line}: \`${mention.path}\`: no such file or directory`);
      }
    }
  }

  console.log(`Paths of docs: ${checked} in ${files.length} file(s); ${problems} problem(s).`);

  return (problems === 0) ? 0 : 1;
}

exit(main());
