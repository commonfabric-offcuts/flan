import { RelativeLink } from 'flan-tester/site/RelativeLink.js';

/** Files, each with a link to another, and the other. */
const LINKS = [
  ['a/b.md', './c.md', 'a/c.md'],
  ['a/b.md', './b.md', 'a/b.md'],
  ['a/b.md', './c/d.md', 'a/c/d.md'],
  ['a/b.md', '../c.md', 'c.md'],
  ['b.md', './a/c.md', 'a/c.md'],
  ['a/b/c/d.md', '../../e/b/c.md', 'a/e/b/c.md'],

  // Only a directory is shared, and not a file of its name.
  ['a/b/c.md', '../b', 'a/b']
];

test.each(LINKS)('from `%s`, `%s` is between it and `%s`', (from, link, to) => {
  expect(RelativeLink.between(from, to)).toBe(link);
  expect(RelativeLink.resolve(from, link)).toBe(to);
});

test('resolve() takes a link which is not in its shortest form', () => {
  expect(RelativeLink.resolve('a/b.md', 'c.md')).toBe('a/c.md');
  expect(RelativeLink.resolve('a/b.md', './x/../../c.md')).toBe('c.md');
});
