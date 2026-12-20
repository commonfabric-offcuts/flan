import { MarkdownFiller } from 'flan-tester/reference/MarkdownFiller.js';

/** Words, of five characters each, which take 95 columns in all. */
const WORDS = Array(16).fill('abcde').join(' ');

/** A line of them which is as full as it can be. */
const FULL = Array(13).fill('abcde').join(' ');

/** The rest of them. */
const REST = Array(3).fill('abcde').join(' ');

describe('fill()', () => {
  test('joins and breaks the lines of a paragraph', () => {
    expect(MarkdownFiller.fill('a\nb')).toStrictEqual(['a b']);
    expect(MarkdownFiller.fill(`${WORDS}\n\nb`))
      .toStrictEqual([FULL, REST, '', 'b']);
  });

  test('begins the first line and the others as told', () => {
    expect(MarkdownFiller.fill('a\n\nb', '* ', '  '))
      .toStrictEqual(['* a', '', '  b']);
  });

  test('fills list items, each with its indentation', () => {
    expect(MarkdownFiller.fill(`* ${WORDS}\n  * b\n    c\n1. d`))
      .toStrictEqual([`* ${FULL}`, `  ${REST}`, '  * b c', '1. d']);
  });

  test('never begins a line with a word which would be a marker', () => {
    expect(MarkdownFiller.fill(`${FULL} - ${REST}`))
      .toStrictEqual([`${FULL} -`, REST]);
  });

  test('does not break a code span which fits on a line', () => {
    const span = '`name :: Type`';

    expect(MarkdownFiller.fill(`${FULL.slice(6)} ${span}`))
      .toStrictEqual([FULL.slice(6), span]);
  });

  test.each([
    ['a fenced block', '```\na\n\n  b\n```'],
    ['a fence in a longer one', '````\n```\na\nb\n````'],
    ['a `<pre>` block', '<pre>\na\nb\n</pre>'],
    ['a table', '| a | b |\n|:--|:--|\n| c | d |'],
    ['a comment', '<!-- a -->\n<!-- b -->'],
    ['a quote', '> a\n> b']
  ])('keeps %s as it is', (what_unused, text) => {
    expect(MarkdownFiller.fill(`x\ny\n${text}\n\nz`))
      .toStrictEqual(['x y', ...text.split('\n'), '', 'z']);
  });
});
