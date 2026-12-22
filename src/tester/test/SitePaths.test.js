import { DocNode } from 'flan-tester/site/DocNode.js';
import { SitePaths } from 'flan-tester/site/SitePaths.js';

/** The kind of each thing in a made-up project. */
const KINDS = new Map([
  ['README.md', 'file'],
  ['docs/flan', 'dir'],
  ['docs/flan/README.md', 'file'],
  ['docs/flan/a/b.md', 'file'],
  ['docs/flan/a/c.png', 'file'],
  ['docs/flan/a/d.fval', 'file'],
  ['src', 'dir']
]);

const PATHS = new SitePaths(
  new Map([
    ['README.md', 'index.html'],
    ['docs/flan/README.md', 'flan/index.html'],
    ['docs/flan/a/b.md', 'flan/a/b.html'],
    ['src/ref', 'ref/index.html'],
    ['src/ref/README.md', 'other.html'],
    ['src/ref/x.flan', 'ref/x.html'],
    ['src/ref/skel/x.flan', 'ref/x.html']
  ]),
  (path) => /** @type {?('file' | 'dir')} */ (KINDS.get(path) ?? null));

const GITHUB = 'https://github.com/commonfabric-offcuts/flan';

describe('placeOf()', () => {
  test.each`
    path                     | expected
    ${'README.md'}           | ${'index.html'}
    ${'docs/flan/README.md'} | ${'flan/index.html'}
    ${'docs/flan/a/b.md'}    | ${'flan/a/b.html'}
    ${'docs/flan/a/c.png'}   | ${'flan/a/c.png'}
  `('is `$expected` for `$path`', ({ path, expected }) => {
    expect(SitePaths.placeOf(path)).toBe(expected);
  });
});

describe('pageOf()', () => {
  // No file need be there for a page to stand for its path.
  test.each`
    path                     | expected
    ${'README.md'}           | ${'index.html'}
    ${'docs/flan'}           | ${'flan/index.html'}
    ${'docs/flan/a/b.md'}    | ${'flan/a/b.html'}
    ${'src/ref/x.flan'}      | ${'ref/x.html'}
    ${'src/ref/skel/x.flan'} | ${'ref/x.html'}
    ${'src/ref'}             | ${'ref/index.html'}
    ${'src/ref/skel'}        | ${null}
    ${'docs/flan/a'}         | ${null}
    ${'src/x.flan'}          | ${null}
  `('is `$expected` for `$path`', ({ path, expected }) => {
    expect(PATHS.pageOf(path)).toBe(expected);
  });
});

describe('hrefOf()', () => {
  test.each`
    from               | page                 | anchor  | expected
    ${'flan/a/b.html'} | ${'flan/index.html'} | ${'x'}  | ${'../index.html#x'}
    ${'flan/a/b.html'} | ${'index.html'}      | ${null} | ${'../../index.html'}
    ${'flan/a/b.html'} | ${'flan/a/b.html'}   | ${'x'}  | ${'#x'}
    ${'flan/a/b.html'} | ${'flan/a/b.html'}   | ${null} | ${'./b.html'}
    ${'index.html'}    | ${'flan/a/b.html'}   | ${'é'}  | ${'./flan/a/b.html#%C3%A9'}
  `('is `$expected` from `$from`, for a page', ({ from, page, anchor, expected }) => {
    expect(PATHS.hrefOf(from, new DocNode('link', { page, anchor })))
      .toBe(expected);
  });

  test.each`
    path                    | anchor  | expected
    ${'docs/flan/a/d.fval'} | ${null} | ${'/blob/main/docs/flan/a/d.fval'}
    ${'docs/flan/a/b.md'}   | ${'x'}  | ${'/blob/main/docs/flan/a/b.md#x'}
    ${'src'}                | ${null} | ${'/tree/main/src'}
  `('is `$expected` on GitHub, for a file', ({ path, anchor, expected }) => {
    expect(PATHS.hrefOf('index.html', new DocNode('link', { path, anchor })))
      .toBe(`${GITHUB}${expected}`);
  });

  test('is the place on the site of an image', () => {
    const image = new DocNode(
      'image', { path: 'docs/flan/a/c.png', alt: 'C', width: null });

    expect(PATHS.hrefOf('index.html', image)).toBe('./flan/a/c.png');
  });

  test('is a URL as it is', () => {
    expect(PATHS.hrefOf('index.html', new DocNode('link', { url: 'https://x/?y' })))
      .toBe('https://x/?y');
  });

  test.each`
    from               | rest                 | expected
    ${'index.html'}    | ${''}                | ${'./index.html'}
    ${'index.html'}    | ${'flan/'}           | ${'./flan/index.html'}
    ${'index.html'}    | ${'flan/#x'}         | ${'./flan/index.html#x'}
    ${'flan/a/b.html'} | ${'r/s.html#%C3%A9'} | ${'../../r/s.html#%C3%A9'}
    ${'flan/a/b.html'} | ${''}                | ${'../../index.html'}
    ${'flan/a/b.html'} | ${'flan/a/b.html#x'} | ${'#x'}
  `('is `$expected` from `$from`, for the site\'s `$rest`', ({ from, rest, expected }) => {
    const url = `${SitePaths.SITE_URL}${rest}`;

    expect(PATHS.hrefOf(from, new DocNode('link', { url }))).toBe(expected);
  });

  test('is a URL as it is, if it only begins like the site\'s', () => {
    const url = `${SitePaths.SITE_URL.slice(0, -1)}-x/`;

    expect(PATHS.hrefOf('index.html', new DocNode('link', { url }))).toBe(url);
  });

  test('throws for a link to nothing', () => {
    expect(() => PATHS.hrefOf('index.html',
      new DocNode('link', { path: 'docs/x.md', anchor: null }))).toThrow();
  });
});
