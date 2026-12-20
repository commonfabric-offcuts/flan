import { MarkdownDoc } from 'flan-tester/lint/MarkdownDoc.js';
import { DocComment } from 'flan-tester/site/DocComment.js';
import { HtmlRenderer } from 'flan-tester/site/HtmlRenderer.js';
import { MarkdownReader } from 'flan-tester/site/MarkdownReader.js';

/**
 * Makes a doc comment.
 *
 * @param {string} text Its text.
 * @returns {DocComment} The doc comment.
 */
function docOf(text) {
  return new DocComment(
    new MarkdownReader(new MarkdownDoc('x.flan', text), () => null).read());
}

describe('firstSentence', () => {
  test.each([
    ['One. Two.', 'One.'],
    ['One.', 'One.'],
    ['One\nline more.\nTwo.', 'One\nline more.'],
    ['Is it? Yes.', 'Is it?'],
    ['It (as it is.) Two.', 'It (as it is.)'],
    ['Version 1.2 of it. Two.', 'Version 1.2 of it.'],
    ['Reads `a. b` and ``c`. d``. Two.',
      'Reads <code>a. b</code> and <code>c`. d</code>.'],
    ['See [x. y](../a.md#b). Two.', 'See x.'],
    ['See [x](../a.md#b). Two.', 'See x.'],
    ['**One. Two.** Three.', '<strong>One.</strong>'],
    ['_One._ Two.', '<em>One.</em>'],
    ['One: two\n\nThree.', 'One: two']
  ])('of %j is %j', (text, expected) => {
    expect(HtmlRenderer.labelOf(docOf(text).firstSentence)).toBe(expected);
  });

  test('is empty where no paragraph is first', () => {
    expect(docOf('* One. Two.').firstSentence).toStrictEqual([]);
    expect(docOf('').firstSentence).toStrictEqual([]);
  });
});

describe('parts', () => {
  /**
   * Gets what each part of a doc comment has.
   *
   * @param {string} text Its text.
   * @returns {Array<*>} The types of the description's blocks, the text of the
   *   list of fields, if there is one, and how many examples there are.
   */
  const partsOf = (text) => {
    const { description, fields, examples } = docOf(text).parts;

    return [
      description.map((node) => node.type), fields?.plainText ?? null,
      examples.length
    ];
  };

  test.each([
    ['one which is only prose', 'A.\n\nB.', ['paragraph', 'paragraph'], null, 0],
    ['code which is not last', 'A.\n\n```\nx\n```\n\nB.',
      ['paragraph', 'codeBlock', 'paragraph'], null, 0],
    ['all of the code at the end', 'A.\n\n```\nx\n```\n\n```\ny\n```',
      ['paragraph'], null, 2],
    ['an example with a comment', 'A.\n\n<!-- examples: skip: why -->\n'
      + '```console\n$ x\n```', ['paragraph'], null, 1],
    ['an example alone', '```\nx\n```', [], null, 1],
    ['fields', 'A.\n\n* `a :: Int`: B.\n* `b :: X | @y`:\n  C.\n\n```\nx\n```',
      ['paragraph'], 'a :: Int: B.b :: X | @y:\nC.', 1],
    ['fields with others', '* `a`: B.\n* `b :: Int`: C.', [],
      'a: B.b :: Int: C.', 0],
    ['another list', 'A.\n\n* `a`: B.\n* C.', ['paragraph', 'list'], null, 0],
    ['fields which are not last', 'A.\n\n* `a :: Int`: B.\n\nC.',
      ['paragraph', 'list', 'paragraph'], null, 0],
    ['nothing', '', [], null, 0]
  ])('are right for %s', (what_unused, text, ...expected) => {
    expect(partsOf(text)).toStrictEqual(expected);
  });
});
