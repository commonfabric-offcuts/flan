/**
 * Checks the relative links in the project's Markdown files, in the doc
 * comments which the reference is made from, and in the entries of the error
 * catalog. Usage:
 *
 *     node check-links.js <project-dir>
 *
 * We read every Markdown file in the project (see `DocFiles`), and every doc of
 * the system Flan modules and the skeletons (see `ProjectReader`, which needs
 * the built JS tree), for its links (see `MarkdownDoc`, which also states what
 * counts as a link: code spans and fenced code are not prose), and leave alone
 * a link with a URL scheme (`https:`, `mailto:`, ...). Any other must name a
 * file or directory that exists, relative to the linking file (or the linking
 * file itself, for a bare `#anchor`); a directory stands for its `README.md`,
 * which must exist. The entries of the manual's catalog of runtime errors are
 * made from the code (see `ErrorCatalog`, which needs the built JS tree too),
 * and a link in one is relative to the catalog's page, but a problem with it is
 * reported at the problem's docs, in `ProblemDocs.js`.
 *
 * An anchor must be one the target Markdown file's headings make, by GitHub's
 * rules, those of the catalog's page with its entries in it. A `.flan` file
 * which a page of the reference is made from stands for the page, and an anchor
 * on it must be that of a section of the page, or of the entry of something
 * which the file itself declares (see `PageOutline`). An anchor on anything
 * else is a problem.
 *
 * Exits 0 if all is well, 1 with a report if not, 2 on usage problems.
 */

import { readFile, stat } from 'node:fs/promises';
import { posix } from 'node:path';
import { argv, exit } from 'node:process';

import { DocCommentFile } from '../reference/DocCommentFile.js';
import { PageOutline } from '../reference/PageOutline.js';
import { ProjectReader } from '../reference/ProjectReader.js';
import { ErrorCatalog } from '../site/ErrorCatalog.js';
import { ErrorCatalogReader } from '../site/ErrorCatalogReader.js';
import { DocFiles } from './DocFiles.js';
import { MarkdownDoc } from './MarkdownDoc.js';

/** @type {RegExp} Matcher for a destination with a URL scheme. */
const SCHEME_REGEX = /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/\/)/;

/**
 * Gets the kind of thing at a path.
 *
 * @param {string} path The path.
 * @returns {Promise<?string>} `file`, `dir`, or `null` if nothing is there.
 */
async function kindOf(path) {
  try {
    const stats = await stat(path);
    return stats.isDirectory() ? 'dir' : 'file';
  } catch {
    return null;
  }
}

/**
 * Checks one link.
 *
 * @param {string} projectDir The project directory.
 * @param {Map<string, MarkdownDoc>} docs The loaded files, by path, to
 *   which a file read for its anchors is added.
 * @param {?Map<string, Set<string>>} entries The anchors on each file which the
 *   reference is made from, by path, or `null` if they are not known, and so
 *   not checked.
 * @param {MarkdownDoc} doc The linking file.
 * @param {string} destination The link's destination.
 * @returns {Promise<?string>} A problem description, or `null` if the link
 *   is good.
 */
async function problemOf(projectDir, docs, entries, doc, destination) {
  if (destination === '') {
    return 'empty destination';
  } else if (destination.startsWith('/')) {
    return 'absolute path; links are relative';
  }

  const hashAt = destination.indexOf('#');
  let   path   = (hashAt < 0) ? destination : destination.slice(0, hashAt);
  let   anchor = (hashAt < 0) ? null : destination.slice(hashAt + 1);

  try {
    path   = decodeURIComponent(path);
    anchor = (anchor === null) ? null : decodeURIComponent(anchor);
  } catch {
    return 'malformed percent-encoding';
  }

  let target = (path === '')
    ? doc.path
    : posix.normalize(posix.join(posix.dirname(doc.path), path));
  const kind = await kindOf(posix.join(projectDir, target));

  if (kind === null) {
    return 'no such file or directory';
  } else if (kind === 'dir') {
    target = posix.join(target, 'README.md');
    if ((await kindOf(posix.join(projectDir, target))) !== 'file') {
      return 'directory has no README.md';
    }
  }

  if (anchor === null) {
    return null;
  } else if (target.endsWith('.flan')) {
    if (entries === null) {
      return null;
    } else if (!entries.has(target)) {
      return 'anchor on a file which the reference is not made from';
    }

    return entries.get(target)?.has(anchor)
      ? null
      : `the reference has no entry \`#${anchor}\` for what \`${target}\` declares`;
  } else if (!target.endsWith('.md')) {
    return 'anchor on a file which is neither Markdown nor Flan';
  }

  let targetDoc = docs.get(target);

  if (!targetDoc) {
    const text = await readFile(posix.join(projectDir, target), 'utf8');
    targetDoc = new MarkdownDoc(target, text);
    docs.set(target, targetDoc);
  }

  return targetDoc.anchors.has(anchor)
    ? null
    : `no heading makes the anchor \`#${anchor}\` in \`${target}\``;
}

/**
 * Runs the check.
 *
 * @returns {Promise<number>} The exit status.
 */
async function main() {
  const projectDir = argv[2];

  if (!projectDir || (argv.length !== 3)) {
    console.error('Usage: node check-links.js <project-dir>');
    return 2;
  }

  const files      = await DocFiles.load(projectDir);
  const docs       = new Map(files.map((doc) => [doc.path, doc]));
  const namespaces = await ProjectReader.readElseNull(projectDir);
  const comments   = DocCommentFile.allDocs(namespaces ?? []);
  const entries    = namespaces && new Map(PageOutline.allOf(namespaces)
    .flatMap((outline) => outline.sourcePaths.map((path) =>
      /** @type {[string, Set<string>]} */ ([path, outline.anchorsOf(path)]))));
  let   checked    = 0;
  let   problems   = 0;

  if (namespaces === null) {
    problems++;
    console.log('FAIL The links in the doc comments of system Flan, and the anchors of those to them, were not checked: see the problems which `check-reference.js` reports.');
  }

  // The manual's catalog of runtime errors has its entries, which are made
  // from the code, on the site; a link to the page is to that page.
  const catalog  = await ErrorCatalogReader.read(projectDir);
  const pageText = docs.get(ErrorCatalog.PAGE)?.text
    ?? await readFile(posix.join(projectDir, ErrorCatalog.PAGE), 'utf8');

  for (const problem of catalog.problems) {
    problems++;
    console.log(`FAIL ${problem}`);
  }

  try {
    docs.set(ErrorCatalog.PAGE, new MarkdownDoc(
      ErrorCatalog.PAGE, catalog.pageOf(pageText).text));
  } catch (e) {
    problems++;
    console.log(`FAIL ${(e instanceof Error) ? e.message : String(e)}`);
  }

  for (const entry of catalog.entries) {
    const doc = new MarkdownDoc(ErrorCatalog.PAGE, entry.text);

    for (const { destination } of doc.links) {
      if (SCHEME_REGEX.test(destination)) {
        continue;
      }

      checked++;

      const problem =
        await problemOf(projectDir, docs, entries, doc, destination);

      if (problem !== null) {
        problems++;
        console.log(`FAIL ${catalog.placeOf(entry)}: \`${destination}\`: ${problem}`);
      }
    }
  }

  for (const doc of [...files, ...comments]) {
    for (const { line, destination } of doc.links) {
      if (SCHEME_REGEX.test(destination)) {
        continue;
      }

      checked++;

      const problem =
        await problemOf(projectDir, docs, entries, doc, destination);

      if (problem !== null) {
        problems++;
        console.log(`FAIL ${doc.path}:${line}: \`${destination}\`: ${problem}`);
      }
    }
  }

  console.log(`Links: ${checked} relative link(s) in ${files.length} file(s), ${comments.length} doc(s) of system Flan, and ${catalog.entries.length} entries of the error catalog; ${problems} problem(s).`);

  return (problems === 0) ? 0 : 1;
}

exit(await main());
