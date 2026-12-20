import { DocNode } from 'flan-tester/site/DocNode.js';
import { SitePaths } from 'flan-tester/site/SitePaths.js';

/** The kind of each thing in a made-up project. */
const KINDS = new Map([
  ['README.md', 'file'],
  ['docs/manual', 'dir'],
  ['docs/manual/README.md', 'file'],
  ['docs/manual/a/b.md', 'file'],
  ['docs/manual/a/c.png', 'file'],
  ['docs/manual/a/d.fval', 'file'],
  ['src', 'dir']
]);

const PATHS = new SitePaths(
  [
    'README.md', 'docs/manual/README.md', 'docs/manual/a/b.md',
    'docs/manual/a/c.png'
  ],
  (path) => /** @type {?('file' | 'dir')} */ (KINDS.get(path) ?? null));

const GITHUB = 'https://github.com/commonfabric-offcuts/flan';

describe('sitePathOf()', () => {
  test.each`
    source                     | expected
    ${'README.md'}             | ${'index.html'}
    ${'docs/manual/README.md'} | ${'manual/index.html'}
    ${'docs/manual/a/b.md'}    | ${'manual/a/b.html'}
    ${'docs/manual/a/c.png'}   | ${'manual/a/c.png'}
  `('is `$expected` for `$source`', ({ source, expected }) => {
    expect(SitePaths.sitePathOf(source)).toBe(expected);
  });
});

describe('hrefOf()', () => {
  test.each`
    from                    | path                       | anchor    | expected
    ${'docs/manual/a/b.md'} | ${'docs/manual/README.md'} | ${'x'}    | ${'../index.html#x'}
    ${'docs/manual/a/b.md'} | ${'docs/manual'}           | ${null}   | ${'../index.html'}
    ${'docs/manual/a/b.md'} | ${'README.md'}             | ${null}   | ${'../../index.html'}
    ${'docs/manual/a/b.md'} | ${'docs/manual/a/c.png'}   | ${null}   | ${'./c.png'}
    ${'docs/manual/a/b.md'} | ${'docs/manual/a/b.md'}    | ${'x'}    | ${'#x'}
    ${'README.md'}          | ${'docs/manual/a/b.md'}    | ${'é'}    | ${'./manual/a/b.html#%C3%A9'}
    ${'README.md'}          | ${'docs/manual/a/d.fval'}  | ${null}   | ${`${GITHUB}/blob/main/docs/manual/a/d.fval`}
    ${'README.md'}          | ${'src'}                   | ${null}   | ${`${GITHUB}/tree/main/src`}
  `('is `$expected` from `$from`', ({ from, path, anchor, expected }) => {
    expect(PATHS.hrefOf(from, new DocNode('link', { path, anchor })))
      .toBe(expected);
  });

  test('is a URL as it is', () => {
    expect(PATHS.hrefOf('README.md', new DocNode('link', { url: 'https://x/?y' })))
      .toBe('https://x/?y');
  });

  test.each`
    from                    | rest                  | expected
    ${'README.md'}          | ${''}                 | ${'./index.html'}
    ${'README.md'}          | ${'manual/'}          | ${'./manual/index.html'}
    ${'README.md'}          | ${'manual/#x'}        | ${'./manual/index.html#x'}
    ${'docs/manual/a/b.md'} | ${'r/s.html#%C3%A9'}  | ${'../../r/s.html#%C3%A9'}
    ${'docs/manual/a/b.md'} | ${''}                 | ${'../../index.html'}
    ${'docs/manual/a/b.md'} | ${'manual/a/b.html#x'} | ${'#x'}
  `('is `$expected` from `$from`, for the site\'s `$rest`', ({ from, rest, expected }) => {
    const url = `${SitePaths.SITE_URL}${rest}`;

    expect(PATHS.hrefOf(from, new DocNode('link', { url }))).toBe(expected);
  });

  test('is a URL as it is, if it only begins like the site\'s', () => {
    const url = `${SitePaths.SITE_URL.slice(0, -1)}-x/`;

    expect(PATHS.hrefOf('README.md', new DocNode('link', { url }))).toBe(url);
  });

  test('throws for a link to nothing', () => {
    expect(() => PATHS.hrefOf('README.md',
      new DocNode('link', { path: 'docs/x.md', anchor: null }))).toThrow();
  });
});
