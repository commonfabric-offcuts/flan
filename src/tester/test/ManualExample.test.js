import { Example, ExampleBlock } from 'fabrival-tester/lint/ManualExample.js';
import { MarkdownDoc } from 'fabrival-tester/lint/MarkdownDoc.js';

/**
 * Finds the example blocks of a page given as lines.
 *
 * @param {Array<string>} lines The page's lines.
 * @returns {Array<ExampleBlock>} The blocks.
 */
function blocksOf(lines) {
  return ExampleBlock.allIn(new MarkdownDoc('page.md', lines.join('\n')));
}

/**
 * Makes an example showing the given output lines.
 *
 * @param {Array<string>} output The output lines.
 * @returns {Example} The example.
 */
function showing(output) {
  return new Example(1, 'fvi', output);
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
  `('rejects $what', ({ lines }) => {
    expect(() => blocksOf(lines)).toThrow(/^page\.md:\d+: /);
  });
});

describe('continues()', () => {
  test.each`
    text                    | expected
    ${'fvi \'a b\''}        | ${false}
    ${'fvi \'a'}            | ${true}
    ${'fvi "a\\"b'}         | ${true}
    ${'fvi "a\\"b"'}        | ${false}
    ${'fvi $\'a\\\'b'}      | ${true}
    ${'fvi $\'a\\\'b\''}    | ${false}
    ${'fvi \'a\\\''}        | ${false}
    ${'fvi a \\'}           | ${true}
    ${'fvi \'a \\'}         | ${true}
    ${'fvi a\\ b'}          | ${false}
    ${'echo $?'}            | ${false}
  `('returns $expected for $text', ({ text, expected }) => {
    expect(Example.continues(text)).toBe(expected);
  });
});

describe('matches()', () => {
  test('matches the output lines, each with a newline', () => {
    expect(showing(['a', 'b']).matches('a\nb\n')).toBe(true);
    expect(showing(['a', 'b']).matches('a\nb')).toBe(false);
    expect(showing(['a', 'b']).matches('a\nb\nc\n')).toBe(false);
    expect(showing([]).matches('')).toBe(true);
    expect(showing([]).matches('x\n')).toBe(false);
  });

  test('takes regular-expression characters literally', () => {
    expect(showing(['[1.5]* (x)']).matches('[1.5]* (x)\n')).toBe(true);
    expect(showing(['[1.5]']).matches('[105]\n')).toBe(false);
  });

  test('takes `...` as any text, line breaks included', () => {
    const e = showing(['{', '  a: [...],', '  ...', '}']);

    expect(e.matches('{\n  a: [1, 2],\n  b: 1,\n  c: 2\n}\n')).toBe(true);
    expect(e.matches('{\n  a: [],\n  \n}\n')).toBe(true);
    expect(e.matches('{\n  b: [1],\n  c\n}\n')).toBe(false);
  });
});
