import { MarkdownDoc } from 'flan-tester/lint/MarkdownDoc.js';

/**
 * Gets the destinations of a text's links.
 *
 * @param {string} text The Markdown text.
 * @returns {Array<string>} The destinations, in order.
 */
function destinations(text) {
  return new MarkdownDoc('x.md', text).links.map((l) => l.destination);
}

describe('blocks', () => {
  test('finds a fenced block with its line, info string, and lines', () => {
    const doc = new MarkdownDoc('x.md', 'Intro.\n\n```js\na\nb\n```\n');

    expect(doc.blocks.length).toBe(1);
    expect(doc.blocks[0].line).toBe(3);
    expect(doc.blocks[0].info).toBe('js');
    expect(doc.blocks[0].lines).toStrictEqual(['a', 'b']);
    expect(doc.blocks[0].comment).toBeNull();
  });

  test('takes an indented fence and unindents its lines', () => {
    const doc = new MarkdownDoc('x.md', '* Item:\n\n  ```\n  a\n    b\n  ```\n');

    expect(doc.blocks[0].lines).toStrictEqual(['a', '  b']);
  });

  test('closes a fence only with a long enough run of the same character', () => {
    const doc = new MarkdownDoc(
      'x.md', '````\n```\n~~~~\n````\n~~~\n```\n~~~\n');

    expect(doc.blocks.map((b) => b.lines)).toStrictEqual(
      [['```', '~~~~'], ['```']]);
  });

  test('gets the HTML comment before a block, across blank lines', () => {
    const doc = new MarkdownDoc(
      'x.md', '<!-- hello there -->\n\n```\na\n```\n\ntext\n```\nb\n```\n');

    expect(doc.blocks.map((b) => b.comment))
      .toStrictEqual(['hello there', null]);
  });
});

describe('textWithLinks()', () => {
  test('replaces each destination, and nothing else', () => {
    const text = [
      '[a](one.md) `[b](one.md)` <a href="two.md">c</a>', '',
      '```', '[d](one.md)', '```', '', '![e](<one two.md> "One")', ''
    ].join('\n');

    expect(new MarkdownDoc('x.md', text).textWithLinks((d) => `<${d}>`))
      .toBe([
        '[a](<one.md>) `[b](one.md)` <a href="<two.md>">c</a>', '',
        '```', '[d](one.md)', '```', '', '![e](<<one two.md>> "One")', ''
      ].join('\n'));
  });
});

describe('links', () => {
  test('finds inline links and images, with titles and angle brackets', () => {
    expect(destinations(
      '[a](one.md) ![b](two.png "Two") [c](<three four.md>) [d](x.md#y)'))
      .toStrictEqual(['one.md', 'two.png', 'three four.md', 'x.md#y']);
  });

  test('finds a link whose text spans lines, at its destination\'s line', () => {
    const doc = new MarkdownDoc('x.md', 'See the [FVJ1\npage](fvj1.md).\n');

    expect(doc.links.map((l) => [l.line, l.destination]))
      .toStrictEqual([[2, 'fvj1.md']]);
  });

  test('finds HTML src and href attributes', () => {
    expect(destinations('<img src="a.png" alt="x"> <a href="b.md">b</a>'))
      .toStrictEqual(['a.png', 'b.md']);
  });

  test('ignores code spans, fenced code, and HTML comments', () => {
    const text = [
      'Call `x[\'a\'](key)` or ``y](z)``.',
      '',
      '```',
      '[no](fence.md)',
      '```',
      '',
      '<!-- [no](comment.md) -->',
      '[yes](real.md)'
    ].join('\n');

    expect(destinations(text)).toStrictEqual(['real.md']);
  });

  test('takes an unmatched backtick as literal', () => {
    expect(destinations('A lone ` then [a](a.md).\n\nAnd `b`.'))
      .toStrictEqual(['a.md']);
  });

  test('does not let a code span cross a blank line', () => {
    expect(destinations('Open `\n\n[a](a.md) close `.'))
      .toStrictEqual(['a.md']);
  });

  test('keeps balanced parentheses in a destination', () => {
    expect(destinations('[a](x_(y).md)')).toStrictEqual(['x_(y).md']);
  });
});

describe('headings', () => {
  test('has each heading\'s level, text, and anchor, in order', () => {
    const doc = new MarkdownDoc('x.md', [
      'The `a` page', '============', '', 'B', '-', '', '### `c` ###', '',
      '```', '# no', '```', '', '## B', ''
    ].join('\n'));

    expect(doc.headings.map((h) => [h.level, h.text, h.anchor]))
      .toStrictEqual([
        [1, 'The `a` page', 'the-a-page'],
        [2, 'B',            'b'],
        [3, '`c`',          'c'],
        [2, 'B',            'b-1']
      ]);
  });
});

describe('anchors', () => {
  test.each`
    heading                              | expected
    ${'Reading strings'}                 | ${'reading-strings'}
    ${'The `--tty` option'}              | ${'the---tty-option'}
    ${'`fvi` CLI tool'}                  | ${'fvi-cli-tool'}
    ${'What is _really_ **bold**'}       | ${'what-is-really-bold'}
    ${'The `_model_get` hook'}           | ${'the-_model_get-hook'}
    ${'A [link](x.md) here'}             | ${'a-link-here'}
    ${'Reading (the default), à la 漢字'} | ${'reading-the-default-à-la-漢字'}
    ${'Values: 1.5 & more!'}             | ${'values-15--more'}
    ${'Area in m² and ½ cup'}            | ${'area-in-m-and--cup'}
    ${'Roman Ⅻ and circled Ⓐ'}           | ${'roman-ⅻ-and-circled-ⓐ'}
    ${'Arrows → and ★ stars'}            | ${'arrows--and--stars'}
  `('are `$expected` for $heading', ({ heading, expected }) => {
    expect([...new MarkdownDoc('x.md', `# ${heading}`).anchors])
      .toStrictEqual([expected]);
  });

  test('come from ATX and setext headings', () => {
    const doc = new MarkdownDoc(
      'x.md', 'Title\n=====\n\n## Part one ##\n\nSub\n---\n\n### `code`\n');

    expect([...doc.anchors]).toStrictEqual(
      ['title', 'part-one', 'sub', 'code']);
  });

  test('come from a setext heading which is just a code span', () => {
    const doc = new MarkdownDoc('x.md', '`Thing`\n=======\n\n### `.Thing`\n');

    expect([...doc.anchors]).toStrictEqual(['thing', 'thing-1']);
  });

  test('number repeated headings', () => {
    const doc = new MarkdownDoc('x.md', '## Notes\n\n## Notes\n\n## Notes\n');

    expect([...doc.anchors]).toStrictEqual(['notes', 'notes-1', 'notes-2']);
  });

  test('do not come from fenced code or list items', () => {
    const doc = new MarkdownDoc(
      'x.md', '```\n# not\n```\n\n* item\n---\n\n#tag is not a heading\n');

    expect([...doc.anchors]).toStrictEqual([]);
  });
});
