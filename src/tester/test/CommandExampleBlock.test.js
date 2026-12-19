import { CommandExampleBlock } from 'flan-tester/lint/CommandExampleBlock.js';
import { MarkdownDoc } from 'flan-tester/lint/MarkdownDoc.js';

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
      '```console',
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
      '```console',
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

  test('reads an interactive session as one example', () => {
    const [block] = blocksOf([
      '```console', '$ flan', '> 1 + 2', '3', '> _', '3', '', '$ fvi', '```'
    ]);

    expect(block.examples.map((e) => e.entries))
      .toStrictEqual([['1 + 2', '_'], null]);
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

  test('requires the info string `console` on an example block', () => {
    expect(() => blocksOf(['```', '$ fvi', '```'])).toThrow(
      'page.md:1: Expected the info string `console` on a command example\'s'
        + ' block.');
    expect(() => blocksOf(['```console', 'fvi', '$ fvi', '```'])).toThrow(
      'page.md:1: Expected a `console` block to begin with a `$ ` command.');
  });

  test('takes a skip marker\'s reason', () => {
    const [block] = blocksOf([
      '<!-- examples: skip: reads host files -->',
      '```console',
      '$ fvi < some.txt',
      '```'
    ]);

    expect(block.skipReason).toBe('reads host files');
    expect(block.examples.length).toBe(1);
  });

  test.each`
    what                                   | lines
    ${'a marker without a reason'}         | ${['<!-- examples: skip -->', '```console', '$ fvi', '```']}
    ${'an unknown marker'}                 | ${['<!-- examples: run -->', '```console', '$ fvi', '```']}
    ${'a marker before a non-example'}     | ${['<!-- examples: skip: x -->', '```', 'text', '```']}
    ${'output after a blank line'}         | ${['```console', '$ fvi', 'a', '', 'b', '```']}
    ${'a session with no entry'}           | ${['```console', '$ flan', '3', '```']}
    ${'a command continuing past the end'} | ${['```console', '$ fvi \'a', '```']}
  `('throws for $what', ({ lines }) => {
    expect(() => blocksOf(lines)).toThrow(/^page\.md:\d+: /);
  });
});
