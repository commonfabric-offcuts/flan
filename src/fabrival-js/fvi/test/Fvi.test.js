/* global TextEncoder */

import { Fabrival } from '@this/fabrival';
import { Fvi } from '@this/fvi';

/**
 * Makes an input over bytes, as `Fvi.run()` opens one.
 *
 * @param {Uint8Array} bytes The bytes.
 * @returns {{ read: Function, close: Function }} The input.
 */
function inputOver(bytes) {
  let at = 0;

  return {
    read: (buffer) => {
      const count = Math.min(buffer.length, bytes.length - at);
      buffer.set(bytes.subarray(at, at + count));
      at += count;
      return count;
    },
    close: () => null
  };
}

/**
 * Runs `fvi` in-process with the given arguments and an empty stdin,
 * collecting its output. The files it may open are given by name; opening
 * any other (stdin included) is an error, as a missing file is.
 *
 * @param {Array<string>} args The arguments.
 * @param {object} [files] The openable files, name to text (or bytes).
 * @returns {{ status: number, stdout: string, stderr: string }} The result.
 */
function run(args, files = {}) {
  const out = { 1: [], 2: [] };
  const status = Fvi.run(args, {
    version:         'test',
    isTTY:           false,
    columns:         null,
    env:             {},
    queryBackground: () => null,
    write:           (fd, text) => out[fd].push(text),
    openSource:      (path) => {
      if (!Object.hasOwn(files, path)) {
        throw new Error('Cannot open file.');
      }
      const content = files[path];
      return inputOver(
        (typeof content === 'string') ? new TextEncoder().encode(content) : content);
    }
  });

  return { status, stdout: out[1].join(''), stderr: out[2].join('') };
}

beforeAll(() => {
  Fabrival.init();
});

describe('variables', () => {
  test('binds `value` to each value read', () => {
    const result = run(
      ['--read-from=in.fval', '--write-format=compact', 'value.type; value'],
      { 'in.fval': '[1] "a"' });

    expect(result).toStrictEqual(
      { status: 0, stdout: '"array"\n[1]\n"string"\n"a"\n', stderr: '' });
  });

  test('is a usage error for an unbound variable, naming the first in source order', () => {
    for (const [expression, name] of [
      ['foo', 'foo'],
      ['foo.length', 'foo'],
      ['(foo)', 'foo'],
      ['value; foo', 'foo'],
      ['bar; foo; value', 'bar'],
      ['(value["a"]).length; (x)[0]; y', 'x']
    ]) {
      const result = run(['--read-from=in.fval', expression], { 'in.fval': '[1]' });

      expect(result.status).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe(
        `fvi: Unbound variable: \`${name}\`.\nTry \`fvi --help\`.\n`);
    }
  });

  test('keeps the reserved words as literals', () => {
    expect(run(['--read=nothing', '--write-format=compact', 'true.type; null.type; nan.type']))
      .toStrictEqual({ status: 0, stdout: '"boolean"\n"null"\n"float"\n', stderr: '' });
  });
});

describe('--read=nothing', () => {
  test('evaluates the expression list once, opening no source', () => {
    const result =
      run(['--read=nothing', '--write-format=compact', '[1, 2, 3].length; "a"']);

    expect(result).toStrictEqual({ status: 0, stdout: '3\n"a"\n', stderr: '' });
  });

  test('is a usage error for an expression which mentions `value`', () => {
    for (const expression of ['value', '[1].length; value.type', '(value)']) {
      const result = run(['--read=nothing', expression]);

      expect(result.status).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe(
        'fvi: Unbound variable: `value` (there is no input with `--read=nothing`).\n'
        + 'Try `fvi --help`.\n');
    }
  });

  test('is a usage error for any other variable, without the hint', () => {
    const result = run(['--read=nothing', '[1].length; foo']);

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(
      'fvi: Unbound variable: `foo`.\nTry `fvi --help`.\n');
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

describe('--tty-color-palette=@<path>', () => {
  const ARGS = ['--read=nothing', '--write-format=compact',
    '--tty-color=on:ansi16'];

  test('reads the palette from the named file', () => {
    const files  = { 'p.fval': '{ key: { bold: null, color: "red" } }' };
    const result = run([...ARGS, '--tty-color-palette=@p.fval', '{ a: 1 }'],
      files);

    expect(result).toStrictEqual({
      status: 0,
      stdout: '{\x1b[31ma\x1b[0m:\x1b[31m1\x1b[0m}\n',
      stderr: ''
    });
  });

  test('accepts the `fval1:` prefix and a per-mode record in the file', () => {
    const files = {
      'p.fval': 'fval1: { light: { key: { color: "green" } }, '
        + 'dark: { key: { color: "red" } } }'
    };
    const result = run([...ARGS, '--tty-color-palette=@p.fval', '{ a: 1 }'],
      files);

    expect(result.status).toBe(0);
    expect(result.stdout).toBe('{\x1b[1;32ma\x1b[0m:\x1b[31m1\x1b[0m}\n');
  });

  test('does not accept stdin', () => {
    const result = run([...ARGS, '--tty-color-palette=@-', '1'],
      { '-': '{}' });

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(
      'fvi: `--tty-color-palette` cannot be read from stdin.\n'
      + 'Try `fvi --help`.\n');
  });

  test('is a usage error naming a file that cannot be opened', () => {
    const result = run([...ARGS, '--tty-color-palette=@nope.fval', '1']);

    expect(result.status).toBe(2);
    expect(result.stderr).toBe(
      'fvi: --tty-color-palette: nope.fval: Cannot open file.\n'
      + 'Try `fvi --help`.\n');
  });

  test('is a usage error naming a file whose contents are not a palette',
    () => {
      const cases = [
        ['{ string: 7 }', 'bad.fval'],
        ['[1, 2]', 'list.fval'],
        ['{ a: 1', 'cut.fval'],
        ['{} {}', 'two.fval']
      ];

      for (const [text, name] of cases) {
        const result = run([...ARGS, `--tty-color-palette=@${name}`, '1'],
          { [name]: text });

        expect(result.status).toBe(2);
        expect(result.stdout).toBe('');
        expect(result.stderr).toMatch(
          new RegExp(`^fvi: --tty-color-palette: ${name}: .+\\nTry `));
      }
    });

  test('is a usage error naming a file that is not UTF-8', () => {
    const result = run([...ARGS, '--tty-color-palette=@bin.fval', '1'],
      { 'bin.fval': new Uint8Array([0x7b, 0xff, 0x7d]) });

    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/^fvi: --tty-color-palette: bin\.fval: /);
  });

  test('gives the inline form the same error without a file name', () => {
    const result = run([...ARGS, '--tty-color-palette={ string: 7 }', '1']);
    const viaFile = run([...ARGS, '--tty-color-palette=@p.fval', '1'],
      { 'p.fval': '{ string: 7 }' });

    expect(result.status).toBe(2);
    expect(viaFile.stderr).toBe(
      result.stderr.replace('--tty-color-palette: ', '--tty-color-palette: p.fval: '));
  });
});

describe('--write-format', () => {
  test('writes the `jsonc` mode line once, before the first value', () => {
    const result = run(
      ['--write-format=jsonc:prefixed', '--read-from=in.fval', 'value; value'],
      { 'in.fval': '[1., 2.] {}' });

    expect(result).toStrictEqual({
      status: 0,
      stdout: '// -*- jsonc -*-\n[\n  1,\n  2\n]\n[\n  1,\n  2\n]\n{}\n{}\n',
      stderr: ''
    });
  });

  test('writes no mode line when there is no output', () => {
    const result = run(
      ['--write-format=jsonc:prefixed', '--read-from=in.fval'],
      { 'in.fval': '  ' });

    expect(result).toStrictEqual({ status: 0, stdout: '', stderr: '' });
  });

  test('writes compact JSON with `json:compact` and `jsonc:compact,prefixed`', () => {
    const files = { 'in.fval': '{ a: [1., "x"] }' };

    expect(run(['--write-format=json:compact', '--read-from=in.fval'], files)
      .stdout).toBe('{"a":[1,"x"]}\n');
    expect(run(['--write-format=jsonc:compact,prefixed', '--read-from=in.fval'],
      files).stdout).toBe('// -*- jsonc -*-\n{"a":[1,"x"]}\n');
  });

  test('takes a variant list alone as `fval1:` and the list', () => {
    const files = { 'in.fval': '[1, 2]' };

    expect(run(['--write-format=compact,prefixed', '--read-from=in.fval'], files)
      .stdout).toBe('fval1:[1,2]\n');
    expect(run(['--write-format=prefixed', '--read-from=in.fval'], files)
      .stdout).toBe('fval1: [\n  1,\n  2\n]\n');
    expect(run(['--write-format=fval1', '--read-from=in.fval'], files)
      .stdout).toBe('[\n  1,\n  2\n]\n');
  });

  test.each`
    option                           | message
    ${'--write-format'}              | ${'`--write-format` needs a format.'}
    ${'--write-format=compact:prefixed'} | ${'`compact` is a variant, not a format: write `compact,prefixed` or `fval1:compact,prefixed`.'}
    ${'--write-format=fvj1:compact'} | ${'`fvj1` takes no `--write-format` variants.'}
    ${'--write-format=json:prefixed'} | ${'`json` does not take the `prefixed` variant (`jsonc` does).'}
    ${'--read-format=fval'}          | ${'Unknown read format: `fval`.'}
    ${'--read-format=fval1:compact'} | ${'`--read-format` takes no variants: `fval1:compact`.'}
    ${'--read-format'}               | ${'`--read-format` needs a format.'}
  `('rejects `$option` as a usage error', ({ option, message }) => {
    const result = run([option, '--read-from=in.fval'], { 'in.fval': '1' });

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(`fvi: ${message}\nTry \`fvi --help\`.\n`);
  });
});
