/**
 * Builds the manual and the reference as a static HTML site. Usage:
 *
 *     node build-site.js <project-dir> <site-dir> <work-dir> <tree-sitter>
 *
 * It reads the Markdown of the manual, which is in `docs/`, and of the
 * project's `README.md`, which is the front page, and it makes the pages of the
 * reference from the doc comments of the system Flan modules and skeletons (see
 * `ProjectReader`, which needs the built JS tree, and `ReferencePages`). The
 * entries of the manual's catalog of runtime errors are made from the built
 * code too, and put in their place on that page (see `ErrorCatalog`). So are
 * the style demos which a page shows, each where a paragraph is nothing but a
 * link to it (see `StyleDemo`). The navigation, and the order of the pages, are
 * those of the list in `docs/README.md` (see `SiteNav`). It writes the site to
 * `<site-dir>`, which is made anew. `<tree-sitter>` is the path of the
 * Tree-sitter CLI, which it highlights code with, by way of files in
 * `<work-dir>`; the built grammars are in `<project-dir>/out/`. Then it checks
 * the links of what it made.
 *
 * It prints each problem in the Markdown, that of the doc comments included
 * (see `MarkdownReader`), and in what it made, all of them in one run, and a
 * count of what is highlighted. If the reference cannot be made from the doc
 * comments as they are, it prints why, and makes nothing.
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
import { MarkdownDoc } from '../lint/MarkdownDoc.js';
import { ProjectReader } from '../reference/ProjectReader.js';
import { ReferenceProblems } from '../reference/ReferenceProblems.js';
import { ErrorCatalog } from './ErrorCatalog.js';
import { ErrorCatalogReader } from './ErrorCatalogReader.js';
import { Highlighter } from './Highlighter.js';
import { MarkdownReader } from './MarkdownReader.js';
import { PageLayout } from './PageLayout.js';
import { ReferencePages } from './ReferencePages.js';
import { SiteChecker } from './SiteChecker.js';
import { SiteDoc } from './SiteDoc.js';
import { SiteNav } from './SiteNav.js';
import { SitePaths } from './SitePaths.js';
import { StyleDemo } from './StyleDemo.js';

/**
 * The Markdown which the site has a page for each file of: the front page, and
 * the manual, which is all of `docs/` but for the list of its pages and the
 * docs of the project's development.
 */
const MARKDOWN_REGEX = /^(?:README\.md$|docs\/(?!README\.md$|development\/))/;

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

  let namespaces;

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

  const loaded  = await DocFiles.load(projectDir);
  const listing = loaded.find(({ path }) => path === SiteNav.CONTENTS_PATH);

  if (!listing) {
    console.log(`FAIL ${SiteNav.CONTENTS_PATH}: No such file.`);
    return 1;
  }

  const files   = loaded.filter(({ path }) => MARKDOWN_REGEX.test(path));
  const paths   = new SitePaths(
    new Map([
      ...files.map(({ path }) =>
        /** @type {[string, string]} */ ([path, SitePaths.placeOf(path)])),
      ...ReferencePages.pagesOf(namespaces)
    ]),
    (path) => {
      const stats = statSync(join(projectDir, path), { throwIfNoEntry: false });

      if (!stats) {
        return null;
      }

      return stats.isDirectory() ? 'dir' : 'file';
    });
  const pageOf  = (path) => paths.pageOf(path);
  const catalog = await ErrorCatalogReader.read(projectDir);
  const catalogProblems = [...catalog.problems];
  const readers = files.map((file) => {
    if (file.path !== ErrorCatalog.PAGE) {
      return new MarkdownReader(file, pageOf);
    }

    // The catalog's page is read with its entries in it.
    try {
      const { text, placeOf } = catalog.pageOf(file.text);

      return new MarkdownReader(
        new MarkdownDoc(file.path, text), pageOf, placeOf);
    } catch (e) {
      catalogProblems.push((e instanceof Error) ? e.message : String(e));
      return new MarkdownReader(file, pageOf);
    }
  });

  const reference = new ReferencePages(namespaces, pageOf);

  // A paragraph which is nothing but a link to a style demo is the demo.
  const demoProblems = [];
  const withDemos    = (path, blocks) => blocks.flatMap((block) => {
    const demo = StyleDemo.pathOf(block);

    if (demo === null) {
      return [block];
    }

    try {
      return StyleDemo.blocksOf(projectDir, demo);
    } catch (e) {
      demoProblems.push(`${path}: ${(e instanceof Error) ? e.message : String(e)}`);
      return [block];
    }
  });
  const docs      = [
    ...files.map(({ path }, i) =>
      new SiteDoc(SitePaths.placeOf(path), (path === ErrorCatalog.PAGE)
        ? [path, ErrorCatalog.CATALOG_SOURCE, ErrorCatalog.SOURCE]
        : [path], withDemos(path, readers[i].read()))),
    ...reference.render()
  ];

  const highlighter =
    new Highlighter(cliPath, join(projectDir, 'out'), workDir);

  highlighter.highlightAll(docs
    .flatMap((doc) => doc.nodesOf('codeBlock'))
    .flatMap((node) => node.get('parts'))
    .flatMap((part) => part.segments));

  const images = new Set(docs
    .flatMap((doc) => doc.nodesOf('image'))
    .map((node) => node.get('path')));

  const contents = new MarkdownReader(listing, pageOf);
  const nav      = new SiteNav(docs, contents.read());
  const layout   =
    new PageLayout(paths, nav, (segment) => highlighter.get(segment));

  // What to copy to each path on the site, and the pages there.
  const copies = new Map([
    [
      PageLayout.STYLE_PLACE,
      join(dirname(fileURLToPath(import.meta.url)), 'style.css')
    ],
    ...[...images].map((path) =>
      /** @type {[string, string]} */ (
        [SitePaths.placeOf(path), join(projectDir, path)]))
  ]);
  const pages  = new Map(docs.map((doc) => [doc.page, layout.render(doc)]));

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
  const linkProblems = new SiteChecker(new Map([
    ...[...copies.keys()].map((path) =>
      /** @type {[string, ?string]} */ ([path, null])),
    ...[...pages.keys()].map((path) =>
      /** @type {[string, ?string]} */ (
        [path, readFileSync(join(siteDir, path), 'utf-8')]))
  ])).problems();
  const problems     = [
    ...[...readers, contents].flatMap((reader) => reader.problems),
    ...nav.problems, ...reference.problems,
    ...catalogProblems, ...demoProblems,
    ...linkProblems
  ];

  for (const problem of problems) {
    console.log(`FAIL ${problem}`);
  }

  console.log(`Code:\n${countsOf(docs, highlighter).join('\n')}`);
  console.log(`Site: ${pages.size} page(s) in ${siteDir}; ${problems.length} problem(s).`);

  return (problems.length === 0) ? 0 : 1;
}

exit(await main());
