import { MarkdownDoc } from 'flan-tester/lint/MarkdownDoc.js';
import { HtmlRenderer } from 'flan-tester/site/HtmlRenderer.js';
import { MarkdownReader } from 'flan-tester/site/MarkdownReader.js';

/** @typedef {import('flan-tester/site/DocNode.js').DocNode} DocNode */

/** The page for each path of a made-up project which has one. */
const PAGES = new Map([
  ['docs/manual/a/b.md', 'b.html'],
  ['docs/manual/a/c.md', 'c.html'],
  ['docs/manual/d', 'd.html']
]);

/**
 * Reads a page.
 *
 * @param {string} text The Markdown after the page's title.
 * @param {string} [path] The path of the page.
 * @returns {{ nodes: Array<DocNode>, problems: Array<string> }} The blocks
 *   after the title, and the problems.
 */
function read(text, path = 'docs/manual/x.md') {
  const reader = new MarkdownReader(
    new MarkdownDoc(path, `Title\n=====\n\n${text}\n`),
    (each) => PAGES.get(each) ?? null);
  const nodes  = reader.read().slice(1);

  return { nodes, problems: reader.problems };
}

/**
 * Reads a page, and writes its blocks as HTML, with no link or color.
 *
 * @param {string} text The Markdown after the page's title.
 * @returns {string} The HTML.
 */
function htmlOf(text) {
  return HtmlRenderer.labelOf(read(text).nodes);
}

describe('read()', () => {
  test('gives each heading its level and the anchor GitHub makes', () => {
    const { nodes } = read('## A `b`\n\n## A `b`\n\n### C');

    expect(nodes.map((node) => [node.get('level'), node.get('anchor')]))
      .toStrictEqual([[2, 'a-b'], [2, 'a-b-1'], [3, 'c']]);
  });

  test('reads marked text, and character references', () => {
    expect(htmlOf('_a_ **b** `<c>` &lt;&#42; \\* ``d ` e``')).toBe(
      '<p><em>a</em> <strong>b</strong> <code>&lt;c&gt;</code> &lt;* * '
      + '<code>d ` e</code></p>\n');
  });

  test('reads code with metavariables', () => {
    expect(htmlOf('<code>let <i>name</i> = &lt;</code>'))
      .toBe('<p><code>let <var>name</var> = &lt;</code></p>\n');
  });

  test('reads a synopsis, in which Markdown is not interpreted', () => {
    expect(htmlOf('<pre>\nfn <i>f</i>(_a_) `\n  => &lt;b\n</pre>'))
      .toBe('<pre>fn <var>f</var>(_a_) `\n  =&gt; &lt;b</pre>\n');
  });

  test('leaves out HTML comments', () => {
    expect(htmlOf('<!-- a\nb -->\n\nc <!-- d -->e')).toBe('<p>c e</p>\n');
  });

  test('reads lists, tight and loose, nested and numbered', () => {
    expect(htmlOf('* a\n  * b\n* c')).toBe(
      '<ul>\n<li>a\n<ul>\n<li>b</li>\n</ul></li>\n<li>c</li>\n</ul>\n');
    expect(htmlOf('* a\n\n* b')).toBe(
      '<ul>\n<li><p>a</p></li>\n<li><p>b</p></li>\n</ul>\n');
    expect(htmlOf('3. a\n4. b')).toBe(
      '<ol start="3">\n<li>a</li>\n<li>b</li>\n</ol>\n');
  });

  test('reads a table', () => {
    expect(htmlOf('| a | b |\n|:--|--:|\n| `c` | d |')).toBe(
      '<div class="table"><table>\n'
      + '<thead>\n<tr><th class="left">a</th><th class="right">b</th></tr>\n</thead>\n'
      + '<tbody>\n<tr><td class="left"><code>c</code></td><td class="right">d</td></tr>\n</tbody>\n'
      + '</table></div>\n');
  });

  test.each`
    destination           | expected
    ${'https://x.y/#z'}   | ${{ url: 'https://x.y/#z' }}
    ${'#z'}               | ${{ page: 'b.html', anchor: 'z' }}
    ${'./c.md'}           | ${{ page: 'c.html', anchor: null }}
    ${'../d/#%C3%A9'}     | ${{ page: 'd.html', anchor: 'é' }}
    ${'../README.md#q'}   | ${{ path: 'docs/manual/README.md', anchor: 'q' }}
    ${'../../../src/'}    | ${{ path: 'src', anchor: null }}
  `('resolves the link `$destination`', ({ destination, expected }) => {
    const { nodes } = read(`[a](${destination})`, 'docs/manual/a/b.md');
    const link      = nodes[0].children[0];

    for (const name of ['url', 'page', 'path', 'anchor']) {
      expect(link.has(name) ? link.get(name) : undefined).toBe(expected[name]);
    }
  });

  test('reads an image', () => {
    const { nodes } =
      read('a <img src="a.png" width="50%" alt="A &quot;b&quot;">');
    const image     = nodes[0].children[1];

    expect(image.get('path')).toBe('docs/manual/a.png');
    expect(image.get('alt')).toBe('A "b"');
    expect(image.get('width')).toBe('50%');
  });

  test.each`
    info         | kind         | languages
    ${''}        | ${'other'}   | ${['types']}
    ${'json5'}   | ${'fval1'}   | ${['fval1', 'types']}
    ${'scala'}   | ${'flan'}    | ${['flan']}
    ${'ts'}      | ${'types'}   | ${['types']}
  `('reads a block with the info string `$info`', ({ info, kind, languages }) => {
    const { nodes } = read(`\`\`\`${info}\na\n\n  b\n\`\`\``);

    expect(nodes[0].get('kind')).toBe(kind);
    expect(nodes[0].get('parts').map((part) => part.segments))
      .toStrictEqual([[{ text: 'a\n\n  b', languages }]]);
  });

  test('reads a command example in a list', () => {
    const { nodes } = read('* a\n\n  ```console\n  $ flan\n  > 1\n  1\n  ```');
    const block     = nodes[0].children[0].children[1];

    expect(block.get('kind')).toBe('console');
    expect(block.get('parts').map((part) => part.prompt))
      .toStrictEqual(['$ ', '> ', '']);
  });
});

describe('problems', () => {
  test('is empty for a page with none', () => {
    expect(read('## a\n\n`b` <code><i>c</i></code>').problems)
      .toStrictEqual([]);
  });

  test('has each at the place which the reader is given for its line', () => {
    const reader = new MarkdownReader(
      new MarkdownDoc('x.md', 'Title\n=====\n\nOne.\n\n> two\n'),
      () => null, (line) => `y.js:${line * 10}: \`Y\``);

    reader.read();
    expect(reader.problems).toStrictEqual(
      ['y.js:60: `Y`: A line which begins with `>` is a quotation: > two']);
  });

  test('has a line which begins with `>`, whose text is still read', () => {
    const { nodes, problems } = read('* a <code>b\n  >= c</code> d');

    expect(problems).toStrictEqual([
      'docs/manual/x.md:4: `<code>` is not closed before the end of its paragraph.',
      'docs/manual/x.md:5: A line which begins with `>` is a quotation: >= c</code> d',
      'docs/manual/x.md:5: No such element is open: </code>'
    ]);
    expect(nodes[0].plainText).toBe('a b= c d');
  });

  test('has a backtick which is not a code span\'s', () => {
    expect(read('`a`\nb `c \\`d\\`.` e').problems).toStrictEqual(
      ['docs/manual/x.md:5: A backtick here is not a code span\'s: .` e']);
  });

  test('has a `|` in a code span in a table, which ends the cell', () => {
    const { problems } = read('| a | b |\n|---|---|\n| c | d |\n| `|` | e |');

    expect(problems.length).not.toBe(0);
    expect(problems[0]).toMatch(/^docs\/manual\/x\.md:7: /);
    expect(read('| a | b |\n|---|---|\n| `\\|` | e |').problems)
      .toStrictEqual([]);
  });

  test('has a tag which the docs do not use, with the line of each', () => {
    expect(read('a `<b>` <i>c</i>\n\n* d <b>\n* e\n  <b>').problems)
      .toStrictEqual([
        'docs/manual/x.md:6: The docs do not use this HTML tag: <b>',
        'docs/manual/x.md:8: The docs do not use this HTML tag: <b>'
      ]);
  });

  test('has a second title', () => {
    expect(read('# b').problems)
      .toStrictEqual(['docs/manual/x.md:4: A page has one title: # b']);
  });
});

test('reports a problem by its line, under blank lines too', () => {
  const reader = new MarkdownReader(
    new MarkdownDoc('src/x.flan', '\n\n\nAn x.\n\nOf `y\\`.` kind.'),
    () => null);

  expect(reader.read().map((node) => node.type))
    .toStrictEqual(['paragraph', 'paragraph']);
  expect(reader.problems.map((problem) => problem.split(': ')[0]))
    .toStrictEqual(['src/x.flan:6']);
});

describe('what it does not read', () => {
  test.each`
    what                        | text
    ${'a block of HTML'}        | ${'<div>a</div>'}
    ${'an info string'}         | ${'```python\na\n```'}
    ${'a rule'}                 | ${'a\n\n***\n\nb'}
    ${'an absolute link'}       | ${'[a](/b)'}
    ${'a character reference'}  | ${'&eacute;'}
  `('throws for $what', ({ text }) => {
    expect(() => read(text)).toThrow(/^docs\/manual\/x\.md:\d+: /);
  });
});
