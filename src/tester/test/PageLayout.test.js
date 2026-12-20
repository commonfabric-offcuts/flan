import { DocNode } from 'flan-tester/site/DocNode.js';
import { PageLayout } from 'flan-tester/site/PageLayout.js';
import { SiteDoc } from 'flan-tester/site/SiteDoc.js';
import { SiteNav } from 'flan-tester/site/SiteNav.js';
import { SitePaths } from 'flan-tester/site/SitePaths.js';

/**
 * Renders a page, beside the top page of a made-up site, and gets its header
 * and its footer.
 *
 * @param {string} page The path of the page.
 * @param {Array<string>} sources What it is made from, with no `.` in the name
 *   of a directory.
 * @returns {{ header: string, footer: string }} The HTML of the two.
 */
function endsOf(page, sources) {
  const docOf  = (place, from) => new SiteDoc(place, from, [
    new DocNode('heading', { level: 1, anchor: 'x' }, [DocNode.text('X')])
  ]);
  const docs   = [docOf('m/index.html', ['m.md']), docOf(page, sources)];
  const layout = new PageLayout(
    new SitePaths(docs.map((doc) => doc.page),
      (path) => path.includes('.') ? 'file' : 'dir'),
    new SiteNav(docs, ['m']), () => null);
  const html   = layout.render(docs[1]);

  return {
    header: /<header>.*<\/header>/s.exec(html)?.[0] ?? '',
    footer: /<footer>\n(.*)\n<\/footer>/s.exec(html)?.[1] ?? ''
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
