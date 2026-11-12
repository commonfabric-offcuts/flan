import { CommandExample } from 'fabrival-tester/lint/CommandExample.js';

/**
 * Makes an example showing the given output lines.
 *
 * @param {Array<string>} output The output lines.
 * @returns {CommandExample} The example.
 */
function showing(output) {
  return new CommandExample(1, 'fvi', output);
}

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
    expect(CommandExample.continues(text)).toBe(expected);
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
