import { DocNode } from 'flan-tester/site/DocNode.js';
import { SiteDoc } from 'flan-tester/site/SiteDoc.js';
import { SiteNav } from 'flan-tester/site/SiteNav.js';

/**
 * Makes a document whose title is its page's name.
 *
 * @param {string} page The path of its page.
 * @param {Array<string>} [sections] The anchors of its sections.
 * @returns {SiteDoc} The document.
 */
function docOf(page, sections = []) {
  const headingOf = (level, text) => new DocNode(
    'heading', { level, anchor: text }, [DocNode.text(text)]);

  return new SiteDoc(page, [page.replace(/html$/, 'md')], [
    headingOf(1, page.split('/').at(-1) ?? ''),
    ...sections.map((text) => headingOf(2, text))
  ]);
}

/**
 * Makes a link to a page, labeled with its path in capitals.
 *
 * @param {string} page The path of the page.
 * @param {?string} [anchor] The anchor, if any.
 * @returns {DocNode} The link.
 */
function linkTo(page, anchor = null) {
  return new DocNode(
    'link', { page, anchor }, [DocNode.text(page.toUpperCase())]);
}

/**
 * Makes a list, of items each of which is given as an array: its inline nodes,
 * or just a page's path for a link to the page; and then the items under it, if
 * there are any.
 *
 * @param {...[string|Array<DocNode>, ...Array<*>]} items The items.
 * @returns {DocNode} The list.
 */
function listOf(...items) {
  return new DocNode('list', { start: null, isTight: true },
    items.map(([what, ...under]) => new DocNode('item', {}, [
      new DocNode(
        'paragraph', {}, (typeof what === 'string') ? [linkTo(what)] : what),
      ...((under.length === 0) ? [] : [listOf(...under)])
    ])));
}

const DOCS = [
  docOf('index.html'),
  docOf('m/a.html'),
  docOf('m/b.html', ['one', 'two']),
  docOf('m/index.html'),
  docOf('r/c.html', ['one']),
  docOf('r/d.html'),
  docOf('r/index.html')
];

const NAV = new SiteNav(DOCS, [
  new DocNode('paragraph', {}, [linkTo('m/a.html')]),
  listOf(
    ['index.html'],
    ['m/index.html',
      ['m/b.html', ['m/a.html']],
      [[DocNode.text('See '), linkTo('r/c.html')]]],
    ['r/index.html', [[DocNode.text('group')], ['r/c.html'], ['r/d.html']]])
]);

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

/**
 * Gets the problems of a navigation for two pages, `a.html` and `b.html`.
 *
 * @param {...[string|Array<DocNode>, ...Array<*>]} items The items of its list.
 * @returns {Array<string>} The problems.
 */
function problemsOf(...items) {
  return new SiteNav([docOf('a.html'), docOf('b.html')], [listOf(...items)])
    .problems;
}

describe('roots', () => {
  test('has the places at the top, in order', () => {
    expect(NAV.roots.map((node) => node.doc?.page))
      .toStrictEqual(['index.html', 'm/index.html', 'r/index.html']);
  });

  test('has each place labeled with the text of its link, or its own', () => {
    expect(NAV.roots.flatMap((root) => root.children)
      .map(({ label, isElsewhere }) => [label, isElsewhere]))
      .toStrictEqual([['M/B.HTML', false], ['R/C.HTML', true], ['group', false]]);
  });
});

describe('trailTo()', () => {
  test('has the places which the list has a page under', () => {
    expect(NAV.trailTo('m/a.html').map((node) => node.doc?.page))
      .toStrictEqual(['m/index.html', 'm/b.html', 'm/a.html']);
  });

  test('is to the page\'s own place', () => {
    expect(NAV.trailTo('r/c.html').map((node) => node.label))
      .toStrictEqual(['R/INDEX.HTML', 'group', 'R/C.HTML']);
  });
});

describe('neighborsOf()', () => {
  test.each`
    page              | previous          | next
    ${'index.html'}   | ${undefined}      | ${'m/index.html'}
    ${'m/index.html'} | ${'index.html'}   | ${'m/b.html'}
    ${'m/a.html'}     | ${'m/b.html'}     | ${'r/index.html'}
    ${'r/c.html'}     | ${'r/index.html'} | ${'r/d.html'}
    ${'r/d.html'}     | ${'r/c.html'}     | ${undefined}
    ${'x.html'}       | ${undefined}      | ${undefined}
  `('for $page, are $previous and $next', ({ page, previous, next }) => {
    const found = NAV.neighborsOf(page);

    expect(found.previous?.page).toBe(previous);
    expect(found.next?.page).toBe(next);
  });
});

describe('problems', () => {
  test('is empty for a list which has every page once', () => {
    expect(NAV.problems).toStrictEqual([]);
  });

  test('has a page which the list does not have', () => {
    expect(problemsOf(['a.html'])).toStrictEqual([
      'docs/contents.md: `b.md`: Expected one entry for its page, `b.html`; got 0.'
    ]);
  });

  test('has a page which the list has only as one elsewhere', () => {
    expect(problemsOf(
      ['a.html'], [[DocNode.text('See '), linkTo('b.html')]]
    )).toStrictEqual([
      'docs/contents.md: `b.md`: Expected one entry for its page, `b.html`; got 0.'
    ]);
  });

  test('has a page which the list has twice', () => {
    expect(problemsOf(['a.html', ['b.html']], ['b.html'])).toStrictEqual([
      'docs/contents.md: `b.md`: Expected one entry for its page, `b.html`; got 2.'
    ]);
  });

  test.each`
    what                    | link
    ${'which is not there'} | ${linkTo('c.html')}
    ${'by an anchor on it'} | ${linkTo('a.html', 'x')}
    ${'by a URL'}           | ${new DocNode('link', { url: 'x' }, [DocNode.text('A')])}
  `('has an entry for a page $what, but none for one under it', ({ link }) => {
    expect(problemsOf(['a.html'], [[link], ['b.html']])).toStrictEqual([
      `docs/contents.md: \`${link.plainText}\`: Expected a link to a page of the site.`
    ]);
  });

  test('has an entry which is of no form', () => {
    expect(problemsOf(
      ['a.html'], ['b.html'], [[linkTo('b.html'), DocNode.text(': more')]]
    )).toStrictEqual([
      'docs/contents.md: `B.HTML: more`: Expected a link alone, "See" and a link, or text with no link.'
    ]);
  });
});

describe('htmlFor()', () => {
  test('has the places under the top, and those on the way to the page', () => {
    expect(linksFor('m/a.html')).toStrictEqual([
      'index.html', 'm/index.html', 'm/b.html', 'm/a.html*', 'r/c.html',
      'r/index.html', 'r/c.html', 'r/d.html'
    ]);
  });

  test('has the sections of the page, and then the places under it', () => {
    expect(linksFor('m/b.html')).toStrictEqual([
      'index.html', 'm/index.html', 'm/b.html*', '#one', '#two', 'm/a.html',
      'r/c.html', 'r/index.html', 'r/c.html', 'r/d.html'
    ]);
  });

  test('has the page as the current one only at its own place', () => {
    expect(linksFor('r/c.html')).toStrictEqual([
      'index.html', 'm/index.html', 'm/b.html', 'r/c.html', 'r/index.html',
      'r/c.html*', '#one', 'r/d.html'
    ]);
  });
});
