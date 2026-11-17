import { Mode } from 'fabrival-tester/diff/Mode.js';

describe('Mode', () => {
  test('has the standard modes, each named once', () => {
    const names = Mode.ALL.map((m) => m.name);

    expect(new Set(names).size).toBe(names.length);
    expect(names).toStrictEqual([
      'fval1', 'fval1-compact', 'fval1-prefixed', 'fvj1', 'json',
      'json-compact', 'jsonc', 'jsonc-compact', 'debug', 'debug-compact',
      'hash', 'hash-sha256', 'hash-flan', 'type'
    ]);
  });

  test('finds a standard mode by name', () => {
    expect(Mode.named('fvj1')).toBe(Mode.ALL[3]);
  });

  test('throws for a name of no standard mode', () => {
    expect(() => Mode.named('program-1')).toThrow();
  });

  test('makes the arguments of a mode without a program', () => {
    expect(Mode.named('json-compact').argsFor('fvj1')).toStrictEqual([
      '--read-format=fvj1', '--write-format=json:compact'
    ]);
  });

  test('makes the arguments of a mode with a program, after `--`', () => {
    expect(Mode.named('hash').argsFor('fval1', ['--read-from=a.fval']))
      .toStrictEqual([
        '--read-format=fval1', '--write-format=compact', '--read-from=a.fval',
        '--', 'value.hash(@fid1)'
      ]);
  });

  test('makes the mode of a given program', () => {
    const mode = Mode.program(2, '-value');

    expect(mode.name).toBe('program-2');
    expect(mode.argsFor('fval1')).toStrictEqual([
      '--read-format=fval1', '--write-format=compact', '--', '-value'
    ]);
  });
});
