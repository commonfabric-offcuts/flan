import { DocPathMention } from 'flan-tester/lint/DocPathMention.js';

describe('allIn()', () => {
  test.each`
    what                             | text                            | expected
    ${'a path in a comment'}         | ${'// See `docs/a/b.md`, 2.'}   | ${['docs/a/b.md']}
    ${'one which ends a sentence'}   | ${'It is in docs/a.md.'}        | ${['docs/a.md']}
    ${'one of a directory'}          | ${'in `docs/a/`'}               | ${['docs/a/']}
    ${'one which begins with `./`'}  | ${'[x](./docs/a.md#b)'}         | ${['./docs/a.md']}
    ${'one after a variable'}        | ${'"${projectDir}/docs/a.md"'}  | ${['docs/a.md']}
    ${'each of two'}                 | ${'docs/a.md docs/b.md'}        | ${['docs/a.md', 'docs/b.md']}
    ${'no relative link'}            | ${'[x](../docs/a.md)'}          | ${[]}
    ${'no path in another directory'} | ${'archive/labs/docs/a.md'}    | ${[]}
    ${'no URL'}                      | ${'https://x.org/docs/a.html'}  | ${[]}
    ${'no other name'}               | ${'mydocs/a.md'}                | ${[]}
  `('finds $what', ({ text, expected }) => {
    expect(DocPathMention.allIn(text).map(({ path }) => path))
      .toStrictEqual(expected);
  });

  test('has the line of each', () => {
    expect(DocPathMention.allIn('docs/a\n\nx docs/b').map(({ line }) => line))
      .toStrictEqual([1, 3]);
  });
});

describe('targetsFrom()', () => {
  test('has the path from the top, and from the directory of the file', () => {
    const [mention] = DocPathMention.allIn('./docs/a.js');

    expect(mention.targetsFrom('src/x/README.md'))
      .toStrictEqual(['docs/a.js', 'src/x/docs/a.js']);
  });
});
