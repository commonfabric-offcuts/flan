import { CommandExample } from 'flan-tester/lint/CommandExample.js';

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

describe('.entries', () => {
  test('is `null` for a command which is not `flan` alone', () => {
    expect(showing(['> 1', '1']).entries).toBeNull();
    expect(new CommandExample(1, 'flan --eval 1', ['1']).entries).toBeNull();
  });

  test('has the entries of a session, without their prompts or output', () => {
    const example = new CommandExample(1, 'flan', [
      '> fn f() {', '|', '|   return 1', '| }', '> f()', '1', '> void'
    ]);

    expect(example.entries)
      .toStrictEqual(['fn f() {\n\n  return 1\n}', 'f()', 'void']);
  });

  test('takes a `| ` line which does not follow an entry\'s as output', () => {
    const example = new CommandExample(1, 'flan', ['> x', 'a', '| b']);

    expect(example.entries).toStrictEqual(['x']);
  });
});

describe('matches()', () => {
  test('takes `...` as an elision in a session\'s output, but not its entries', () => {
    const e = new CommandExample(1, 'flan', ['> [...xs]', '#Iota(...)']);

    expect(e.matches('> [...xs]\n#Iota(12)\n')).toBe(true);
    expect(e.matches('> [1, xs]\n#Iota(12)\n')).toBe(false);
  });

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
