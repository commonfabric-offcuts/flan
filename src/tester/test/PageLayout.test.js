import { DocNode } from 'flan-tester/site/DocNode.js';
import { PageLayout } from 'flan-tester/site/PageLayout.js';
import { SiteDoc } from 'flan-tester/site/SiteDoc.js';
import { SiteNav } from 'flan-tester/site/SiteNav.js';
import { SitePaths } from 'flan-tester/site/SitePaths.js';

/** The documents of a made-up site. */
const DOCS = ['README.md', 'docs/manual/README.md', 'docs/manual/a.md'].map(
  (path) => new SiteDoc(path, [
    new DocNode('heading', { level: 1, anchor: 'x' }, [DocNode.text(path)])
  ]));

const LAYOUT = new PageLayout(
  new SitePaths(DOCS.map((doc) => doc.path), () => null),
  new SiteNav(DOCS, ['docs/manual']), () => null);

describe('render()', () => {
  test.each(DOCS.map((doc) => [doc.path, doc]))(
    'links to the repository, and to the source of `%s`', (path, doc) => {
      const html   = LAYOUT.render(/** @type {SiteDoc} */ (doc));
      const header = /<header>.*<\/header>/s.exec(html)?.[0];
      const footer = /<footer>.*<\/footer>/s.exec(html)?.[0];

      expect(header).toContain(`href="${SitePaths.REPOSITORY_URL}"`);
      expect(footer)
        .toContain(`href="${SitePaths.REPOSITORY_URL}/blob/main/${path}"`);
    });
});
