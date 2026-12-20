import { SiteChecker } from 'flan-tester/site/SiteChecker.js';

/**
 * Checks a site with a page `a/b.html`, and others for it to link to.
 *
 * @param {string} html The page.
 * @returns {Array<string>} The problems.
 */
function problemsOf(html) {
  return new SiteChecker(new Map([
    ['a/b.html', html],
    ['index.html', '<h1 id="é">x</h1>'],
    ['style.css', null]
  ])).problems();
}

test.each`
  html
  ${'<a href="../index.html">a</a>'}
  ${'<a href="../index.html#%C3%A9">a</a>'}
  ${'<p id="x"><a href="#x">a</a>'}
  ${'<link rel="stylesheet" href="../style.css">'}
  ${'<link rel="icon" href="data:,">'}
  ${'<a href="https://x.y/?a&amp;b">a</a>'}
  ${'<a href="http://x.y/">a</a>'}
  ${'&lt;a href="no.html"&gt;'}
`('finds nothing wrong with `$html`', ({ html }) => {
  expect(problemsOf(html)).toStrictEqual([]);
});

test.each`
  what                           | html
  ${'a page which is not there'} | ${'<a href="../x.html">a</a>'}
  ${'an anchor not there'}       | ${'<a href="../index.html#x">a</a>'}
  ${'an anchor not on the page'} | ${'<a href="#x">a</a>'}
  ${'a link from the top'}       | ${'<a href="/index.html">a</a>'}
  ${'a style sheet elsewhere'}   | ${'<link rel="stylesheet" href="https://x.y/z.css">'}
  ${'an image elsewhere'}        | ${'<img src="https://x.y/z.png">'}
  ${'one `id` twice'}            | ${'<p id="x">a</p><p id="x">b</p>'}
`('finds $what', ({ html }) => {
  expect(problemsOf(html).length).toBe(1);
});
