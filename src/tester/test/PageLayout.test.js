import { DocNode } from 'flan-tester/site/DocNode.js';
import { PageLayout } from 'flan-tester/site/PageLayout.js';
import { SiteDoc } from 'flan-tester/site/SiteDoc.js';
import { SiteNav } from 'flan-tester/site/SiteNav.js';
import { SitePaths } from 'flan-tester/site/SitePaths.js';

/**
 * Renders a page, listed after the top page of a made-up site, and gets the
 * parts around its document.
 *
 * @param {string} page The path of the page.
 * @param {Array<string>} sources What it is made from, with no `.` in the name
 *   of a directory.
 * @returns {{ header: string, neighbors: string, footer: string }} The HTML of
 *   its header, of its links to the pages before and after it, and of its
 *   footer.
 */
function endsOf(page, sources) {
  const docOf  = (place, from) => new SiteDoc(place, from, [
    new DocNode('heading', { level: 1, anchor: 'x' }, [DocNode.text(place)])
  ]);
  const docs   = [docOf('m/index.html', ['m.md']), docOf(page, sources)];
  const items  = docs.map((doc) => new DocNode('item', {}, [
    new DocNode('paragraph', {}, [
      new DocNode('link', { page: doc.page, anchor: null }, [DocNode.text('x')])
    ])
  ]));
  const list   = new DocNode('list', { start: null, isTight: true }, items);
  const layout = new PageLayout(
    new SitePaths(new Map(),
      (path) => path.includes('.') ? 'file' : 'dir'),
    new SiteNav(docs, [list]), () => null);
  const html   = layout.render(docs[1]);

  return {
    header:    /<header>.*<\/header>/s.exec(html)?.[0] ?? '',
    neighbors: /<nav class="neighbors"[^>]*>\n(.*?)\n<\/nav>/s.exec(html)?.[1] ?? '',
    footer:    /<footer>\n(.*)\n<\/footer>/s.exec(html)?.[1] ?? ''
  };
}

describe('render()', () => {
  const { REPOSITORY_URL } = SitePaths;

  test('links to the repository, at the top of any page', () => {
    for (const page of ['index.html', 'm/a.html']) {
      expect(endsOf(page, ['a.md']).header)
        .toContain(`<a href="${REPOSITORY_URL}">`);
    }
  });

  test('links to the page before, by its title, and to none after the last', () => {
    expect(endsOf('m/a.html', ['a.md']).neighbors).toBe(
      '<a rel="prev" href="./index.html"><span>Previous</span> m/index.html</a>');
  });

  test.each`
    what              | source     | expected
    ${'the file'}     | ${'a.md'}  | ${'/blob/main/a.md'}
    ${'a directory'}  | ${'src/a'} | ${'/tree/main/src/a'}
  `('links to $what which the page is made from', ({ source, expected }) => {
    expect(endsOf('m/a.html', [source]).footer).toBe(
      `<a href="${REPOSITORY_URL}${expected}">Source of this page</a>`);
  });

  test('links to each of several, by its path', () => {
    const linkTo = (path) =>
      `<a href="${REPOSITORY_URL}/blob/main/${path}"><code>${path}</code></a>`;

    expect(endsOf('m/a.html', ['s/a.flan', 's/b.flan']).footer).toBe(
      `Sources of this page: ${linkTo('s/a.flan')}, ${linkTo('s/b.flan')}`);
  });
});
