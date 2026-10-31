import { Fabrival } from '@this/fabrival';
import { Fvi } from '@this/fvi';

/**
 * Runs `fvi` in-process with the given arguments and an empty stdin,
 * collecting its output.
 *
 * @param {Array<string>} args The arguments.
 * @returns {{ status: number, stdout: string, stderr: string }} The result.
 */
function run(args) {
  const out = { 1: [], 2: [] };
  const status = Fvi.run(args, {
    version:         'test',
    isTTY:           false,
    columns:         null,
    env:             {},
    queryBackground: () => null,
    write:           (fd, text) => out[fd].push(text),
    openSource:      () => {
      throw new Error('Should not have opened a source.');
    }
  });

  return { status, stdout: out[1].join(''), stderr: out[2].join('') };
}

beforeAll(() => {
  Fabrival.init();
});

describe('--read=nothing', () => {
  test('evaluates the expression list once, opening no source', () => {
    const result =
      run(['--read=nothing', '--write-format=compact', '[1, 2, 3].length; "a"']);

    expect(result).toStrictEqual({ status: 0, stdout: '3\n"a"\n', stderr: '' });
  });

  test('is a usage error for an expression which mentions `value`', () => {
    for (const expression of ['value', '[1].length; value.type']) {
      const result = run(['--read=nothing', expression]);

      expect(result.status).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe(
        'fvi: `value` is not available with `--read=nothing`.\n'
        + 'Try `fvi --help`.\n');
    }
  });

  test('is a usage error without an expression', () => {
    const result = run(['--read=nothing']);

    expect(result.status).toBe(2);
    expect(result.stderr).toBe(
      'fvi: `--read=nothing` needs an expression.\nTry `fvi --help`.\n');
  });

  test('is a usage error with `--read-from`', () => {
    const result = run(['--read=nothing', '--read-from=x', '1']);

    expect(result.status).toBe(2);
    expect(result.stderr).toBe(
      'fvi: `--read-from` cannot be combined with `--read=nothing`.\n'
      + 'Try `fvi --help`.\n');
  });

  test('is a usage error with `--read-format`', () => {
    const result = run(['--read=nothing', '--read-format=fvj1', '1']);

    expect(result.status).toBe(2);
    expect(result.stderr).toBe(
      'fvi: `--read-format` cannot be combined with `--read=nothing`.\n'
      + 'Try `fvi --help`.\n');
  });

  test('reports a runtime error with no source name', () => {
    const result = run(['--read=nothing', '1; [1][5]; 2']);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('1\n');
    expect(result.stderr).toBe(
      'fvi: In step `[5]`: Index 5 out of range (length 1).\n');
  });
});
