import { DocNode } from 'flan-tester/site/DocNode.js';
import { SiteDoc } from 'flan-tester/site/SiteDoc.js';
import { SiteNav } from 'flan-tester/site/SiteNav.js';

/**
 * Makes a document whose title is its page's name.
 *
 * @param {string} page The path of its page.
 * @param {Array<string>} [contents] The pages which it lists.
 * @param {Array<string>} [sections] The anchors of its sections.
 * @returns {SiteDoc} The document.
 */
function docOf(page, contents = [], sections = []) {
  const headingOf = (level, text) => new DocNode(
    'heading', { level, anchor: text }, [DocNode.text(text)]);
  const items     = contents.map((to) => new DocNode('item', {}, [
    new DocNode('paragraph', {}, [
      new DocNode('link', { page: to, anchor: null }, [DocNode.text('x')])
    ])
  ]));

  return new SiteDoc(page, ['x.md'], [
    headingOf(1, page.split('/').at(-1) ?? ''),
    new DocNode('list', { start: null, isTight: true }, items),
    ...sections.map((text) => headingOf(2, text))
  ]);
}

const DOCS = [
  docOf('m/index.html', ['m/z.html', 'm/sub/index.html', 'm/b.html']),
  docOf('m/a.html'),
  docOf('m/b.html', [], ['one', 'two']),
  docOf('m/b/p.html'),
  docOf('m/sub/index.html', ['m/sub/y.html', 'm/sub/x.html']),
  docOf('m/sub/x.html'),
  docOf('m/sub/y.html'),
  docOf('m/z.html')
];

const NAV = new SiteNav(DOCS, ['m']);

/**
 * Gets the links and the labels of the navigation for a page.
 *
 * @param {string} page The path of the page.
 * @returns {Array<string>} The `href` of each link, with `*` after that of the
 *   page itself.
 */
function linksFor(page) {
  const doc  = /** @type {SiteDoc} */ (DOCS.find((each) => each.page === page));
  const html = NAV.htmlFor(doc, (to) => to);

  return [...html.matchAll(/href="([^"]*)"( aria-current="page")?/g)]
    .map(([, href, current]) => `${href}${current ? '*' : ''}`);
}

describe('roots', () => {
  test('has the pages as their `index.html` lists them, then the rest', () => {
    expect(NAV.roots[0].children.map((node) => node.doc?.page))
      .toStrictEqual(['m/z.html', 'm/sub/index.html', 'm/b.html', 'm/a.html']);
  });

  test('has the pages of a directory under the page beside it', () => {
    expect(NAV.trailTo('m/b/p.html').map((node) => node.doc?.page))
      .toStrictEqual(['m/index.html', 'm/b.html', 'm/b/p.html']);
  });

  test('throws for a directory with no page and no label', () => {
    expect(() => new SiteNav([docOf('m/index.html'), docOf('m/q/r.html')], ['m']))
      .toThrow('m/q');
  });
});

describe('a page elsewhere which an `index.html` lists', () => {
  const docs = [
    docOf('m/index.html', ['m/b.html', 'r/c.html', 'm/a.html', 'r/c.html']),
    docOf('m/a.html'),
    docOf('m/b.html'),
    docOf('r/index.html', ['r/c.html']),
    docOf('r/c.html', [], ['one'])
  ];
  const nav  = new SiteNav(docs, ['m', 'r']);
  const html = (page) => nav.htmlFor(
    /** @type {SiteDoc} */ (docs.find((doc) => doc.page === page)),
    (to) => to);

  test('is a place there, in its order, labeled with the link\'s text', () => {
    expect(nav.roots[0].children.map((node) => [node.doc?.page, node.label]))
      .toStrictEqual([['m/b.html', 'b.html'], ['r/c.html', 'x'], ['m/a.html', 'a.html']]);
  });

  test('is the page there, but its own place is where it is', () => {
    expect(nav.trailTo('r/c.html').map((node) => node.doc?.page))
      .toStrictEqual(['r/index.html', 'r/c.html']);
    expect([...html('r/c.html').matchAll(/href="([^"]*)"( aria-current)?/g)]
      .map(([, href, current]) => `${href}${current ? '*' : ''}`))
      .toStrictEqual(['m/index.html', 'm/b.html', 'r/c.html', 'm/a.html',
        'r/index.html', 'r/c.html*', '#one']);
  });
});

describe('htmlFor()', () => {
  test('has the places under the top, and those on the way to the page', () => {
    expect(linksFor('m/sub/x.html')).toStrictEqual([
      'm/index.html', 'm/z.html', 'm/sub/index.html', 'm/sub/y.html', 'm/sub/x.html*',
      'm/b.html', 'm/a.html'
    ]);
  });

  test('has the sections of the page, and then the places under it', () => {
    expect(linksFor('m/b.html')).toStrictEqual([
      'm/index.html', 'm/z.html', 'm/sub/index.html', 'm/b.html*', '#one', '#two',
      'm/b/p.html', 'm/a.html'
    ]);
  });
});
