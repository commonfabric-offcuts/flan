import { DocCommentReader } from 'flan-tester/site/DocCommentReader.js';

/** A file with the same problem, a backtick, in each of several places. */
const FILE = {
  sourcePath: 'src/a.flan',
  sourceText: [
    '---', 'A file.', '', 'Of `x\\`.` kind.', '---', '',
    'export class A {',
    '  ---',
    '  Does it.',
    '',
    '  Or `x\\`.` it.',
    '',
    '  * args:',
    '    * y: A y, of two',
    '      lines `x\\`.` long.',
    '  * returns: A `x\\`.` one.',
    '  ---',
    '  public f(y) {}',
    '}', ''
  ].join('\n')
};

/**
 * Gets the page of that file, and no other.
 *
 * @param {string} path The path of a file.
 * @returns {?string} The page.
 */
function pageOf(path) {
  return (path === 'src/a.flan') ? 'a.html' : null;
}

/**
 * Reads docs of that file.
 *
 * @param {...string} texts The docs.
 * @returns {Array<string>} Where each problem is.
 */
function placesIn(...texts) {
  const reader = new DocCommentReader(pageOf);

  for (const text of texts) {
    reader.read(FILE, text);
  }

  return reader.problems.map((problem) => problem.split(': ')[0]);
}

describe('problems', () => {
  test.each`
    what                      | text                                        | line
    ${'a file\'s'}            | ${'A file.\n\nOf `x\\`.` kind.'}            | ${4}
    ${'a member\'s'}          | ${'Does it.\n\nOr `x\\`.` it.'}             | ${11}
    ${'an argument\'s'}       | ${'A y, of two\nlines `x\\`.` long.'}       | ${15}
    ${'a result\'s'}          | ${'A `x\\`.` one.'}                         | ${16}
  `('has the line in the file, for $what doc', ({ text, line }) => {
    expect(placesIn(text)).toStrictEqual([`src/a.flan:${line}`]);
  });

  test('has one problem once, however many times its doc is read', () => {
    const text = 'A file.\n\nOf `x\\`.` kind.';

    expect(placesIn(text, text)).toStrictEqual(['src/a.flan:4']);
  });
});

test('an error for what is not read has the line in the file too', () => {
  const source = {
    sourcePath: 'src/b.flan', sourceText: '// B.\n\n---\nA.\n\n***\n---\n'
  };

  expect(() => new DocCommentReader(pageOf).read(source, 'A.\n\n***'))
    .toThrow(/^src\/b\.flan:6: /);
});

describe('read()', () => {
  test('makes a link to a file which has a page one to the page', () => {
    const [paragraph] = new DocCommentReader(pageOf)
      .read({ sourcePath: 'src/b/c.flan', sourceText: '' },
        'See [a](../a.flan#x), [b](./d.flan), and [c](#y).').blocks;
    const links       =
      paragraph.children.filter((node) => node.type === 'link');

    expect(links.map((link) => ['page', 'path', 'anchor']
      .map((name) => link.has(name) ? link.get(name) : null))).toStrictEqual([
      ['a.html', null, 'x'],
      [null, 'src/b/d.flan', null],
      [null, 'src/b/c.flan', 'y']
    ]);
  });
});
