/**
 * Checks that the changelog has a section for released versions only. Usage:
 *
 *     node check-changelog.js <project-dir>
 *
 * Every second-level heading of `CHANGELOG.md` must be a release's,
 * <code>## <i>version</i> (<i>date</i>)</code>: the changelog has no section
 * for unreleased changes, since a release's entry is written when the
 * version number changes, from the commit history (see "Historical records"
 * in `docs/development/documentation-guidelines.md`). A heading of any other
 * level is not checked.
 *
 * Exits 0 if all is well, 1 with a report if not, 2 on usage problems.
 */

import { readFileSync } from 'node:fs';
import { argv, exit } from 'node:process';

/**
 * @type {RegExp} A release's heading: a version, then its date in
 * parentheses.
 */
const RELEASE_HEADING = /^## \d+\.\d+\.\d+ \(\d{4}-\d{2}-\d{2}\)$/;

/**
 * @type {string} Where the rule is stated, for the report.
 */
const GUIDELINE =
  '"Historical records" in `docs/development/documentation-guidelines.md`';

/**
 * Finds the second-level headings which are not a release's, outside fenced
 * blocks and HTML comments.
 *
 * @param {string} text The changelog's text.
 * @returns {Array<{ line: number, heading: string }>} Each such heading, with
 *   its line number (from 1).
 */
function nonReleaseHeadings(text) {
  const found     = [];
  let   inFence   = false;
  let   inComment = false;

  for (const [index, line] of text.split('\n').entries()) {
    if (inComment) {
      inComment = !line.includes('-->');
    } else if (line.startsWith('```')) {
      inFence = !inFence;
    } else if (inFence) {
      // A fenced block's lines are not headings.
    } else if (line.startsWith('<!--')) {
      inComment = !line.includes('-->');
    } else if (/^##(?!#)/.test(line) && !RELEASE_HEADING.test(line)) {
      found.push({ line: index + 1, heading: line });
    }
  }

  return found;
}

/**
 * Runs the check.
 *
 * @returns {number} The exit status.
 */
function main() {
  const projectDir = argv[2];

  if (!projectDir || (argv.length !== 3)) {
    console.error('Usage: node check-changelog.js <project-dir>');
    return 2;
  }

  const found = nonReleaseHeadings(
    readFileSync(`${projectDir}/CHANGELOG.md`, 'utf-8'));

  for (const { line, heading } of found) {
    console.error(`CHANGELOG.md:${line}: \`${heading}\` is not a release's `
      + 'heading (`## <version> (<date>)`). The changelog has no section for '
      + 'unreleased changes: a release\'s entry is written when the version '
      + `number changes, from the commit history (see ${GUIDELINE}).`);
  }

  console.log(found.length
    ? `Changelog: ${found.length} heading(s) not a release's.`
    : 'Changelog: every section is a release\'s.');
  return found.length ? 1 : 0;
}

exit(main());
