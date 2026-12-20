import { CommandExampleBlock } from 'flan-tester/lint/CommandExampleBlock.js';
import { DocCommentFile } from 'flan-tester/reference/DocCommentFile.js';
import { ReferenceArg } from 'flan-tester/reference/ReferenceArg.js';
import { ReferenceFixture } from 'flan-tester/test/ReferenceFixture.js';

const { classOf, constOf, functionOf, namespaceOf } = ReferenceFixture;

/** A module, whose docs have a link each, and one of them an example. */
const MODULE = [
  '---', 'A module of [a](./a).', '---', '',
  '---',
  'Does it, as in [b](./b).',
  '',
  '* args:',
  '  * x: An x, of two',
  '    lines, [c](./c).',
  '* returns: A [d](./d).',
  '',
  '```console',
  '$ x',
  'y',
  '```',
  '---',
  'export fn f(x) => x', '',
  '---', 'The [e](./e).', '---',
  'export const g = 1', ''
].join('\n');

/** The namespace whose module that is. */
const NAMESPACE = namespaceOf({
  sourceText: MODULE,
  doc:        'A module of [a](./a).',
  exports:    [
    functionOf('f', {
      args:      [new ReferenceArg({
        name: 'x', kind: 'required', key: null, type: null,
        doc:  'An x, of two\nlines, [c](./c).'
      })],
      doc:       'Does it, as in [b](./b).',
      resultDoc: 'A [d](./d).\n\n```console\n$ x\ny\n```'
    }),
    constOf('g', { doc: 'The [e](./e).' })
  ]
});

/**
 * Lists the links in some docs.
 *
 * @param {Array<object>} docs The docs.
 * @returns {Array<string>} Where each is, and what it links to.
 */
function linksIn(docs) {
  return docs.flatMap((doc) => doc.links.map(
    ({ line, destination }) => `${doc.path}:${line}: ${destination}`));
}

describe('allDocs()', () => {
  test('has each doc of a namespace, at its place in the file', () => {
    expect(linksIn(DocCommentFile.allDocs([NAMESPACE]))).toStrictEqual([
      'src/n.flan:2: ./a', 'src/n.flan:6: ./b', 'src/n.flan:10: ./c',
      'src/n.flan:11: ./d', 'src/n.flan:21: ./e'
    ]);
  });

  test('has the examples in them at their places too', () => {
    const [block, ...rest] = DocCommentFile.allDocs([NAMESPACE])
      .flatMap((doc) => CommandExampleBlock.allIn(doc));

    expect(rest).toStrictEqual([]);
    expect(block).toMatchObject({ path: 'src/n.flan', line: 13 });
    expect(block.examples[0].lineOfMismatch('z\n')).toBe(14);
  });

  test('has those of a skeleton, and of classes, each at its own file', () => {
    const cls = classOf('C', [functionOf('m', { doc: 'An [m](./m).' })], {}, {
      sourceText: '---\nA [C](./C).\n---\n// x\nAn [m](./m).\nA [n](./n).\n',
      doc:        'A [C](./C).',
      construct:  functionOf('constructor', { doc: 'A [n](./n).' })
    });

    expect(linksIn(DocCommentFile.allDocs([namespaceOf({
      skeleton: namespaceOf({
        sourcePath: 'src/skel/n.flan',
        sourceText: '\nThe [e](./e).\n',
        isSkeleton: true,
        doc:        null,
        exports:    [constOf('g', { doc: 'The [e](./e).' })],
        classes:    [cls]
      })
    })]))).toStrictEqual([
      'src/skel/n.flan:2: ./e', 'src/n/C.flan:2: ./C', 'src/n/C.flan:6: ./n',
      'src/n/C.flan:5: ./m'
    ]);
  });

  test('has one which is in several places once', () => {
    const doc = 'The [e](./e).';

    expect(linksIn(DocCommentFile.allDocs([namespaceOf({
      sourceText: `\n${doc}\n${doc}\n`,
      exports:    [constOf('g', { doc }), constOf('h', { doc })]
    })]))).toStrictEqual(['src/n.flan:2: ./e']);
  });
});

test('markdownOf() has a text which is not in the file at its start', () => {
  const file =
    new DocCommentFile({ sourcePath: 'a.flan', sourceText: 'x\ny\n' });

  expect(linksIn([file.markdownOf('[z](./z)')])).toStrictEqual(['a.flan:1: ./z']);
  expect(linksIn([file.markdownOf('y')])).toStrictEqual([]);
});
