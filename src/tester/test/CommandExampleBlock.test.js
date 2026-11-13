import { CommandExampleBlock } from 'fabrival-tester/lint/CommandExampleBlock.js';
import { MarkdownDoc } from 'fabrival-tester/lint/MarkdownDoc.js';

/**
 * Finds the example blocks of a page given as lines.
 *
 * @param {Array<string>} lines The page's lines.
 * @returns {Array<CommandExampleBlock>} The blocks.
 */
function blocksOf(lines) {
  return CommandExampleBlock.allIn(new MarkdownDoc('page.md', lines.join('\n')));
}

describe('allIn()', () => {
  test('reads commands and their output, separated by blank lines', () => {
    const [block] = blocksOf([
      'Text.',
      '',
      '```',
      '$ fvi <<<\'1\'',
      '1',
      '',
      '$ fvi --no-read \'[1]\'',
      '[',
      '  1',
      ']',
      '$ echo $?',
      '0',
      '```'
    ]);

    expect(block.path).toBe('page.md');
    expect(block.line).toBe(3);
    expect(block.skipReason).toBeNull();
    expect(block.examples.map((e) => [e.line, e.text, [...e.output]]))
      .toStrictEqual([
        [4, 'fvi <<<\'1\'', ['1']],
        [7, 'fvi --no-read \'[1]\'', ['[', '  1', ']']],
        [11, 'echo $?', ['0']]
      ]);
  });

  test('continues a command over an open quote or a backslash', () => {
    const [block] = blocksOf([
      '```',
      '$ fvi <<<$\'',
      '  [1]',
      '  [2]\'',
      'out',
      '$ fvi --a \\',
      '    --b \'x\'',
      'out2',
      '```'
    ]);

    expect(block.examples.map((e) => [e.text, [...e.output]]))
      .toStrictEqual([
        ['fvi <<<$\'\n  [1]\n  [2]\'', ['out']],
        ['fvi --a \\\n    --b \'x\'', ['out2']]
      ]);
  });

  test('ignores blocks that are not example blocks', () => {
    expect(blocksOf([
      '```js',
      '$ not an example',
      '```',
      '',
      '```',
      'fvi [<option> ...]',
      '$ also not',
      '```'
    ])).toStrictEqual([]);
  });

  test('takes a skip marker\'s reason', () => {
    const [block] = blocksOf([
      '<!-- examples: skip: reads host files -->',
      '```',
      '$ fvi < some.txt',
      '```'
    ]);

    expect(block.skipReason).toBe('reads host files');
    expect(block.examples.length).toBe(1);
  });

  test.each`
    what                                   | lines
    ${'a marker without a reason'}         | ${['<!-- examples: skip -->', '```', '$ fvi', '```']}
    ${'an unknown marker'}                 | ${['<!-- examples: run -->', '```', '$ fvi', '```']}
    ${'a marker before a non-example'}     | ${['<!-- examples: skip: x -->', '```', 'text', '```']}
    ${'output after a blank line'}         | ${['```', '$ fvi', 'a', '', 'b', '```']}
    ${'a command continuing past the end'} | ${['```', '$ fvi \'a', '```']}
  `('throws for $what', ({ lines }) => {
    expect(() => blocksOf(lines)).toThrow(/^page\.md:\d+: /);
  });
});
