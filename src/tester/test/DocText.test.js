import { DocText } from 'flan-tester/reference/DocText.js';

describe('firstSentence', () => {
  test.each([
    ['One. Two.', 'One.'],
    ['One.', 'One.'],
    ['One\nline more.\nTwo.', 'One line more.'],
    ['Is it? Yes.', 'Is it?'],
    ['It (as it is.) Two.', 'It (as it is.)'],
    ['Reads `a. b` and ``c`. d``. Two.', 'Reads `a. b` and ``c`. d``.'],
    ['See [x](../a.md#b). Two.', 'See [x](../a.md#b).'],
    ['\n\nOne. Two.\n', 'One.']
  ])('of %j is %j', (text, expected) => {
    expect(new DocText(text).firstSentence).toBe(expected);
  });

  test.each([[''], ['No end'], ['No end:\n\n* Item.']])(
    'is `null` for %j', (text) => {
      expect(new DocText(text).firstSentence).toBeNull();
    });
});

describe('hasHeading', () => {
  test('is whether there is one, outside fenced blocks', () => {
    expect(new DocText('A.\n\n## B\n').hasHeading).toBe(true);
    expect(new DocText('A.\n\nB\n===\n').hasHeading).toBe(true);
    expect(new DocText('A.\n\n```\n# B\n```\n').hasHeading).toBe(false);
  });
});

describe('parts', () => {
  test('has no examples where no fenced block is last', () => {
    const text = 'A.\n\n```\nx\n```\n\nB.';

    expect(new DocText(text).parts)
      .toStrictEqual({ description: text, examples: '' });
  });

  test('takes every fenced block at the end', () => {
    expect(new DocText('A.\n\n```\nx\n```\n\n```\ny\n```\n').parts)
      .toStrictEqual({
        description: 'A.',
        examples:    '```\nx\n```\n\n```\ny\n```'
      });
  });

  test('takes the comment which marks an example with it', () => {
    const example = '<!-- examples: skip: why -->\n```console\n$ x\n```';

    expect(new DocText(`A.\n\n${example}`).parts)
      .toStrictEqual({ description: 'A.', examples: example });
  });

  test('may be an example alone', () => {
    expect(new DocText('```\nx\n```').parts)
      .toStrictEqual({ description: '', examples: '```\nx\n```' });
  });
});
