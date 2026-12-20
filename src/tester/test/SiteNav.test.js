import { DocNode } from 'flan-tester/site/DocNode.js';
import { SiteDoc } from 'flan-tester/site/SiteDoc.js';
import { SiteNav } from 'flan-tester/site/SiteNav.js';

/**
 * Makes a document whose title is its path's last part.
 *
 * @param {string} path The path.
 * @param {Array<string>} [contents] The paths which it lists.
 * @param {Array<string>} [sections] The anchors of its sections.
 * @returns {SiteDoc} The document.
 */
function docOf(path, contents = [], sections = []) {
  const headingOf = (level, text) => new DocNode(
    'heading', { level, anchor: text }, [DocNode.text(text)]);
  const items     = contents.map((to) => new DocNode('item', {}, [
    new DocNode('paragraph', {}, [
      new DocNode('link', { path: to, anchor: null }, [DocNode.text('x')])
    ])
  ]));

  return new SiteDoc(path, [
    headingOf(1, path.split('/').at(-1) ?? ''),
    new DocNode('list', { start: null, isTight: true }, items),
    ...sections.map((text) => headingOf(2, text))
  ]);
}

const DOCS = [
  docOf('m/README.md', ['m/z.md', 'm/sub', 'm/b.md']),
  docOf('m/a.md'),
  docOf('m/b.md', [], ['one', 'two']),
  docOf('m/b/p.md'),
  docOf('m/sub/README.md', ['m/sub/y.md', 'm/sub/x.md']),
  docOf('m/sub/x.md'),
  docOf('m/sub/y.md'),
  docOf('m/z.md')
];

const NAV = new SiteNav(DOCS, ['m']);

/**
 * Gets the links and the labels of the navigation for a page.
 *
 * @param {string} path The path of the page.
 * @returns {Array<string>} The `href` of each link, with `*` after that of the
 *   page itself.
 */
function linksFor(path) {
  const doc  = /** @type {SiteDoc} */ (DOCS.find((each) => each.path === path));
  const html = NAV.htmlFor(doc, (to) => to);

  return [...html.matchAll(/href="([^"]*)"( aria-current="page")?/g)]
    .map(([, href, current]) => `${href}${current ? '*' : ''}`);
}

describe('roots', () => {
  test('has the pages as their `README.md` lists them, then the rest', () => {
    expect(NAV.roots[0].children.map((node) => node.doc?.path))
      .toStrictEqual(['m/z.md', 'm/sub/README.md', 'm/b.md', 'm/a.md']);
  });

  test('has the pages of a directory under the page beside it', () => {
    expect(NAV.trailTo('m/b/p.md').map((node) => node.doc?.path))
      .toStrictEqual(['m/README.md', 'm/b.md', 'm/b/p.md']);
  });

  test('throws for a directory with no page and no label', () => {
    expect(() => new SiteNav([docOf('m/README.md'), docOf('m/q/r.md')], ['m']))
      .toThrow('m/q');
  });
});

describe('htmlFor()', () => {
  test('has the places under the top, and those on the way to the page', () => {
    expect(linksFor('m/sub/x.md')).toStrictEqual([
      'm/README.md', 'm/z.md', 'm/sub/README.md', 'm/sub/y.md', 'm/sub/x.md*',
      'm/b.md', 'm/a.md'
    ]);
  });

  test('has the sections of the page, and then the places under it', () => {
    expect(linksFor('m/b.md')).toStrictEqual([
      'm/README.md', 'm/z.md', 'm/sub/README.md', 'm/b.md*', '#one', '#two',
      'm/b/p.md', 'm/a.md'
    ]);
  });
});
