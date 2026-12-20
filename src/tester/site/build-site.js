/**
 * Builds the manual and the reference as a static HTML site. Usage:
 *
 *     node build-site.js <project-dir> <site-dir> <work-dir> <tree-sitter>
 *
 * It reads the Markdown of `docs/manual/` and `docs/reference/`, and the
 * project's `README.md`, which is the front page, and writes the site to
 * `<site-dir>`, which is made anew. `<tree-sitter>` is the path of the
 * Tree-sitter CLI, which it highlights code with, by way of files in
 * `<work-dir>`; the built grammars are in `<project-dir>/out/`. Then it checks
 * the links of what it made.
 *
 * What it prints is the problems it finds in the Markdown, which do not stop
 * it, a count of what is highlighted, and any problem in what it made.
 *
 * Exits 0 if all is well, 1 with a report if not, 2 on usage problems.
 */

import {
  copyFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import { argv, exit } from 'node:process';
import { fileURLToPath } from 'node:url';

import { DocFiles } from '../lint/DocFiles.js';
import { Highlighter } from './Highlighter.js';
import { MarkdownReader } from './MarkdownReader.js';
import { PageLayout } from './PageLayout.js';
import { SiteChecker } from './SiteChecker.js';
import { SiteNav } from './SiteNav.js';
import { SitePaths } from './SitePaths.js';

/** @typedef {import('./SiteDoc.js').SiteDoc} SiteDoc */

/** The directories whose pages the site has, in order. */
const ROOT_DIRS = ['docs/manual', 'docs/reference'];

/**
 * Counts what is highlighted, by the kind of block it is in.
 *
 * @param {Array<SiteDoc>} docs The documents.
 * @param {Highlighter} highlighter The highlighter.
 * @returns {Array<string>} A line for each kind.
 */
function countsOf(docs, highlighter) {
  const counts = new Map();

  for (const node of docs.flatMap((doc) => doc.nodesOf('codeBlock'))) {
    const kind  = node.get('kind');
    const count = counts.get(kind) ?? { blocks: 0, highlighted: 0, plain: 0 };

    counts.set(kind, count);
    count.blocks++;

    for (const { segments } of node.get('parts')) {
      for (const segment of segments) {
        if (segment.languages.length !== 0) {
          count[(highlighter.get(segment) === null) ? 'plain' : 'highlighted']++;
        }
      }
    }
  }

  return [...counts]
    .sort(([a], [b]) => (a < b) ? -1 : 1)
    .map(([kind, { blocks, highlighted, plain }]) =>
      `  ${kind}: ${blocks} block(s); ${highlighted} piece(s) of code highlighted, ${plain} plain`);
}

/**
 * Runs the build.
 *
 * @returns {Promise<number>} The exit status.
 */
async function main() {
  const [projectDir, siteDir, workDir, cliPath] = argv.slice(2);

  if (argv.length !== 6) {
    console.error('Usage: node build-site.js <project-dir> <site-dir> <work-dir> <tree-sitter>');
    return 2;
  }

  const readers = (await DocFiles.load(projectDir))
    .filter(({ path }) => (path === PageLayout.HOME_PATH)
      || ROOT_DIRS.some((dir) => path.startsWith(`${dir}/`)))
    .map((doc) => new MarkdownReader(doc));
  const docs    = readers.map((reader) => reader.read());

  for (const problem of readers.flatMap((reader) => reader.problems)) {
    console.log(`Note: ${problem}`);
  }

  const highlighter =
    new Highlighter(cliPath, join(projectDir, 'out'), workDir);

  highlighter.highlightAll(docs
    .flatMap((doc) => doc.nodesOf('codeBlock'))
    .flatMap((node) => node.get('parts'))
    .flatMap((part) => part.segments));

  const images = new Set(docs
    .flatMap((doc) => doc.nodesOf('image'))
    .map((node) => node.get('path')));
  const paths  = new SitePaths(
    [...docs.map((doc) => doc.path), ...images],
    (path) => {
      const stats = statSync(join(projectDir, path), { throwIfNoEntry: false });

      if (!stats) {
        return null;
      }

      return stats.isDirectory() ? 'dir' : 'file';
    });
  const layout = new PageLayout(paths, new SiteNav(docs, ROOT_DIRS),
    (segment) => highlighter.get(segment));

  // What to copy to each path on the site, and the pages there.
  const copies = new Map([
    [
      SitePaths.sitePathOf(PageLayout.STYLE_PATH),
      join(dirname(fileURLToPath(import.meta.url)), 'style.css')
    ],
    ...[...images].map((path) =>
      /** @type {[string, string]} */ (
        [SitePaths.sitePathOf(path), join(projectDir, path)]))
  ]);
  const pages  = new Map(docs.map(
    (doc) => [SitePaths.sitePathOf(doc.path), layout.render(doc)]));

  rmSync(siteDir, { recursive: true, force: true });

  for (const path of [...copies.keys(), ...pages.keys()]) {
    mkdirSync(dirname(join(siteDir, path)), { recursive: true });
  }

  for (const [path, from] of copies) {
    copyFileSync(from, join(siteDir, path));
  }

  for (const [path, html] of pages) {
    writeFileSync(join(siteDir, path), html);
  }

  // The check is of what was written, read back.
  const problems = new SiteChecker(new Map([
    ...[...copies.keys()].map((path) =>
      /** @type {[string, ?string]} */ ([path, null])),
    ...[...pages.keys()].map((path) =>
      /** @type {[string, ?string]} */ (
        [path, readFileSync(join(siteDir, path), 'utf-8')]))
  ])).problems();

  for (const problem of problems) {
    console.log(`FAIL ${problem}`);
  }

  console.log(`Code:\n${countsOf(docs, highlighter).join('\n')}`);
  console.log(`Site: ${pages.size} page(s) in ${siteDir}; ${problems.length} problem(s).`);

  return (problems.length === 0) ? 0 : 1;
}

exit(await main());
