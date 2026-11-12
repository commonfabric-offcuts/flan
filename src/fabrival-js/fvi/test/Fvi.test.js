/* global TextEncoder */

import { Fabrival, StringUtil } from '@this/fabrival';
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
 * @param {object} [env] The environment variables.
 * @param {{ isTTY: boolean, columns: ?number }} [terminal] Whether stdout is
 *   a terminal, and the column count it reports.
 * @returns {{ status: number, stdout: string, stderr: string }} The result.
 */
function run(args, files = {}, env = {},
    terminal = { isTTY: false, columns: null }) {
  const out = { 1: [], 2: [] };
  const status = Fvi.run(args, {
    version:         'test',
    argv:            ['fvi', ...args],
    isTTY:           terminal.isTTY,
    columns:         terminal.columns,
    env,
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

beforeAll(async () => {
  await Fabrival.init();
});

describe('variables', () => {
  test('binds `value` to each value read', () => {
    const result = run(
      ['--read-from=in.fval', '--write-format=compact', 'value.type; value'],
      { 'in.fval': '[1] "a"' });

    expect(result).toStrictEqual(
      { status: 0, stdout: '@array\n[1]\n@string\n"a"\n', stderr: '' });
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
    expect(run(['--no-read', '--write-format=compact', 'true.type; null.type; nan.type']))
      .toStrictEqual({ status: 0, stdout: '@boolean\n@null\n@float\n', stderr: '' });
  });
});

describe('--no-read', () => {
  test('evaluates the expression list once, opening no source', () => {
    const result =
      run(['--no-read', '--write-format=compact', '[1, 2, 3].length; "a"']);

    expect(result).toStrictEqual({ status: 0, stdout: '3\n"a"\n', stderr: '' });
  });

  test('is a usage error for an expression which mentions `value`', () => {
    for (const expression of ['value', '[1].length; value.type', '(value)']) {
      const result = run(['--no-read', expression]);

      expect(result.status).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe(
        'fvi: Unbound variable: `value` (there is no input with `--no-read`).\n'
        + 'Try `fvi --help`.\n');
    }
  });

  test('is a usage error for any other variable, without the hint', () => {
    const result = run(['--no-read', '[1].length; foo']);

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(
      'fvi: Unbound variable: `foo`.\nTry `fvi --help`.\n');
  });

  test('is a usage error without an expression', () => {
    const result = run(['--no-read']);

    expect(result.status).toBe(2);
    expect(result.stderr).toBe(
      'fvi: `--no-read` needs an expression.\nTry `fvi --help`.\n');
  });

  test('takes no value', () => {
    const result = run(['--no-read=yes', '1']);

    expect(result.status).toBe(2);
    expect(result.stderr).toBe(
      'fvi: `--no-read` takes no value.\nTry `fvi --help`.\n');
  });

  test('is a usage error with `--read-from`', () => {
    const result = run(['--no-read', '--read-from=x', '1']);

    expect(result.status).toBe(2);
    expect(result.stderr).toBe(
      'fvi: `--read-from` cannot be combined with `--no-read`.\n'
      + 'Try `fvi --help`.\n');
  });

  test('is a usage error with `--read-value`', () => {
    const result = run(['--no-read', '--read-value=1', '1']);

    expect(result.status).toBe(2);
    expect(result.stderr).toBe(
      'fvi: `--read-value` cannot be combined with `--no-read`.\n'
      + 'Try `fvi --help`.\n');
  });

  test('accepts `--read-format`, variants included', () => {
    for (const format of ['fvj1', 'string:null-terminated', 'json:whole-file']) {
      const result = run(['--no-read', `--read-format=${format}`, '1']);

      expect(result).toStrictEqual({ status: 0, stdout: '1\n', stderr: '' });
    }
  });

  test('reports a runtime error with no source name', () => {
    const result = run(['--no-read', '1; [1][5]; 2']);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('1\n');
    expect(result.stderr).toBe(
      'fvi: In step `[5]`: Index 5 out of range (length 1).\n');
  });
});

describe('--read-format', () => {
  test('reads a series with `multi` (the default), one value with `whole-file`', () => {
    const files = { 'in.fval': '1 2' };

    expect(run(['--read-format=fval1', '--read-from=in.fval'], files).stdout)
      .toBe('1\n2\n');
    expect(run(['--read-format=fval1:multi', '--read-from=in.fval'], files).stdout)
      .toBe('1\n2\n');

    const result = run(['--read-format=fval1:whole-file', '--read-from=in.fval'], files);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(
      'fvi: in.fval:1:3: Unexpected token `2`; expected end of input after the value.\n');
  });

  test('applies `whole-file` to the other formats', () => {
    const files = { 'in.json': '[1] [2]', 'one.json': ' [1] ' };

    expect(run(['--read-format=json:whole-file', '--write-format=compact',
      '--read-from=one.json'], files).stdout).toBe('[1.]\n');
    expect(run(['--read-format=jsonc:whole-file', '--read-from=in.json'], files)
      .status).toBe(1);
    expect(run(['--read-format=json', '--write-format=compact',
      '--read-from=in.json'], files).stdout).toBe('[1.]\n[2.]\n');
  });

  test('is a usage error for a repeated `--read-from` with `whole-file`', () => {
    const result = run(['--read-format=fval1:whole-file', '--read-from=a',
      '--read-from=b']);

    expect(result.status).toBe(2);
    expect(result.stderr).toBe(
      'fvi: `--read-from` can only be repeated with the `multi` variant.\n'
      + 'Try `fvi --help`.\n');
  });

  test('is a usage error for variants with `--read-value`, the default included', () => {
    for (const format of ['fval1:multi', 'fval1:whole-file', 'string:null-separated']) {
      const result = run([`--read-format=${format}`, '--read-value=1']);

      expect(result.status).toBe(2);
      expect(result.stderr).toBe(
        'fvi: `--read-value` cannot be combined with `--read-format` variants.\n'
        + 'Try `fvi --help`.\n');
    }
  });

  test('reports a malformed value as a usage error', () => {
    const result = run(['--read-format=whole-file']);

    expect(result.status).toBe(2);
    expect(result.stderr).toBe(
      'fvi: `whole-file` is a variant, not a format: write `fval1:whole-file`.\n'
      + 'Try `fvi --help`.\n');
    expect(run(['--read-format']).stderr).toBe(
      'fvi: `--read-format` needs a format.\nTry `fvi --help`.\n');
  });

  test('reports an unknown option as a usage error', () => {
    const result = run(['--florp=one-value']);

    expect(result.status).toBe(2);
    expect(result.stderr).toBe(
      'fvi: Unknown option: --florp=one-value\nTry `fvi --help`.\n');
  });
});

describe('writing output', () => {
  const compact = ['--write-format=compact'];

  /**
   * Runs, with a file (if `chunks` is given) whose bytes arrive in the given
   * chunks, one per read, as from a producer that writes a little at a time,
   * logging each read and each write in the order made.
   *
   * @param {Array<string>} args The arguments.
   * @param {?Array<string>} [chunks] The chunks of the file `in.txt`, which
   *   is read if given.
   * @returns {{ status: number, events: Array<string> }} The status, and the
   *   log: `read <byte count>` for each read, and `<fd>: <text>` for each
   *   write.
   */
  function runLogged(args, chunks = null) {
    const fullArgs = (chunks === null) ? args : [...args, '--read-from=in.txt'];
    const events   = [];
    let   at       = 0;
    const status   = Fvi.run(fullArgs, {
      version:         'test',
      argv:            ['fvi', ...fullArgs],
      isTTY:           false,
      columns:         null,
      env:             {},
      queryBackground: () => null,
      write:           (fd, text) => events.push(`${fd}: ${text}`),
      openSource:      () => ({
        read: (buffer) => {
          const bytes = new TextEncoder().encode(chunks?.[at++] ?? '');

          buffer.set(bytes);
          events.push(`read ${bytes.length}`);
          return bytes.length;
        },
        close: () => null
      })
    });

    return { status, events };
  }

  test('writes the results of all the input read so far before reading more', () => {
    expect(runLogged(compact, ['[1]\n[2]\n', 'true\n"x"\n', '{ a: 1 }\n']))
      .toStrictEqual({
        status: 0,
        events: [
          'read 8', '1: [1]\n[2]\n',
          'read 9', '1: true\n"x"\n',
          'read 9', '1: {a:1}\n',
          'read 0'
        ]
      });
  });

  test('writes each string of `string` input before reading more', () => {
    expect(runLogged(['--read-format=string', ...compact], ['a\nb', 'c\r', '\nd\n']))
      .toStrictEqual({
        status: 0,
        events: [
          'read 3', '1: "a"\n',
          'read 2', '1: "bc"\n',
          'read 3', '1: "d"\n',
          'read 0', '1: ""\n'
        ]
      });
  });

  test('writes the results before an error message', () => {
    expect(runLogged(compact, ['[1]\n[2]\n]\n[3]\n']))
      .toStrictEqual({
        status: 1,
        events: [
          'read 14', '1: [1]\n[2]\n',
          '2: fvi: in.txt:3:1: Unexpected token `]`; expected a value.\n'
        ]
      });

    expect(runLogged(['--no-read', ...compact, '1; 2; [1][5]; 3']))
      .toStrictEqual({
        status: 1,
        events: [
          '1: 1\n2\n',
          '2: fvi: In step `[5]`: Index 5 out of range (length 1).\n'
        ]
      });
  });

  test('writes in batches of up to `OUTPUT_BUFFER_SIZE` when nothing calls for a write sooner', () => {
    // Each result is eight characters, `[12345]` and a newline.
    const count  = 10_000;
    const values = Array.from({ length: count }, () => '--read-value=[12345]');
    const result = runLogged([...compact, ...values]);
    const sizes  = result.events.map((e) => e.length - '1: '.length);

    expect(result.status).toBe(0);
    expect(result.events.every((e) => e.startsWith('1: [12345]\n'))).toBe(true);
    expect(sizes).toStrictEqual(
      [Fvi.OUTPUT_BUFFER_SIZE, (count * 8) - Fvi.OUTPUT_BUFFER_SIZE]);
  });
});

describe('--read-format=string', () => {
  const compact = ['--write-format=compact'];

  /**
   * Runs with a file whose bytes arrive one at a time, so that a separator
   * (or a `\r\n`) can straddle chunks.
   *
   * @param {Array<string>} args The arguments.
   * @param {string} text The file's text.
   * @returns {{ status: number, stdout: string, stderr: string }} The result.
   */
  function runByteWise(args, text) {
    const bytes = new TextEncoder().encode(text);
    const out   = { 1: [], 2: [] };
    let   at    = 0;
    const status = Fvi.run([...args, '--read-from=in.txt'], {
      version: 'test', argv: ['fvi', ...args], isTTY: false, columns: null,
      env: {},
      queryBackground: () => null,
      write:           (fd, chunk) => out[fd].push(chunk),
      openSource:      () => ({
        read: (buffer) => {
          if (at >= bytes.length) {
            return 0;
          }
          buffer[0] = bytes[at++];
          return 1;
        },
        close: () => null
      })
    });

    return { status, stdout: out[1].join(''), stderr: out[2].join('') };
  }

  test.each`
    variant                 | text              | stdout
    ${'newline-separated'}  | ${''}             | ${'""\n'}
    ${'newline-separated'}  | ${'a'}            | ${'"a"\n'}
    ${'newline-separated'}  | ${'a\nb'}         | ${'"a"\n"b"\n'}
    ${'newline-separated'}  | ${'a\nb\n'}       | ${'"a"\n"b"\n""\n'}
    ${'newline-separated'}  | ${'\n'}           | ${'""\n""\n'}
    ${'newline-separated'}  | ${'a\r\nb\rc\n'}  | ${'"a"\n"b"\n"c"\n""\n'}
    ${'newline-separated'}  | ${'a\r'}          | ${'"a"\n""\n'}
    ${'newline-separated'}  | ${'a\r\n\r\nb'}   | ${'"a"\n""\n"b"\n'}
    ${'newline-terminated'} | ${''}             | ${''}
    ${'newline-terminated'} | ${'a\n'}          | ${'"a"\n'}
    ${'newline-terminated'} | ${'a\nb\n'}       | ${'"a"\n"b"\n'}
    ${'newline-terminated'} | ${'\n\n'}         | ${'""\n""\n'}
    ${'newline-terminated'} | ${'a\r\nb\r'}     | ${'"a"\n"b"\n'}
    ${'null-separated'}     | ${''}             | ${'""\n'}
    ${'null-separated'}     | ${'a\u0000b\n'}   | ${'"a"\n"b\\n"\n'}
    ${'null-separated'}     | ${'a\u0000'}      | ${'"a"\n""\n'}
    ${'null-terminated'}    | ${'a\u0000b\u0000'} | ${'"a"\n"b"\n'}
    ${'null-terminated'}    | ${'\u0000'}       | ${'""\n'}
  `('splits $text with `$variant`', ({ variant, text, stdout }) => {
    const files = { 'in.txt': text };
    const args  = [`--read-format=string:${variant}`, ...compact];

    expect(run([...args, '--read-from=in.txt'], files))
      .toStrictEqual({ status: 0, stdout, stderr: '' });
    expect(runByteWise(args, text))
      .toStrictEqual({ status: 0, stdout, stderr: '' });
  });

  test('is the default `string` variant', () => {
    expect(run(['--read-format=string', ...compact, '--read-from=in.txt'],
      { 'in.txt': 'a\nb\n' }).stdout).toBe('"a"\n"b"\n""\n');
  });

  test.each`
    variant                 | text            | stdout          | location
    ${'newline-terminated'} | ${'a'}          | ${''}           | ${'1:2'}
    ${'newline-terminated'} | ${'a\nbc'}      | ${'"a"\n'}      | ${'2:3'}
    ${'newline-terminated'} | ${'a\r\nb'}     | ${'"a"\n'}      | ${'2:2'}
    ${'newline-terminated'} | ${'\n\nb'}      | ${'""\n""\n'}   | ${'3:2'}
    ${'null-terminated'}    | ${'a\u0000b'}   | ${'"a"\n'}      | ${'1:4'}
    ${'null-terminated'}    | ${'a\nb'}       | ${''}           | ${'2:2'}
    ${'null-terminated'}    | ${'a\n\u0000b'} | ${'"a\\n"\n'}   | ${'2:3'}
  `('rejects $text with `$variant`, after the complete strings', ({ variant, text, stdout, location }) => {
    const what = variant.startsWith('newline') ? 'a newline' : 'a null';
    const args = [`--read-format=string:${variant}`, ...compact];

    for (const result of [
      run([...args, '--read-from=in.txt'], { 'in.txt': text }),
      runByteWise(args, text)
    ]) {
      expect(result.status).toBe(1);
      expect(result.stdout).toBe(stdout);
      expect(result.stderr)
        .toBe(`fvi: in.txt:${location}: Expected ${what} at end of input.\n`);
    }
  });

  test('reads the whole input as one string with `whole-file`', () => {
    const files = { 'in.txt': 'a\nb\n', 'empty.txt': '' };

    expect(run(['--read-format=string:whole-file', ...compact,
      '--read-from=in.txt'], files).stdout).toBe('"a\\nb\\n"\n');
    expect(run(['--read-format=string:whole-file', ...compact,
      '--read-from=empty.txt'], files).stdout).toBe('""\n');
  });

  test('splits each `--read-from` source on its own', () => {
    const files = { 'a.txt': 'x', 'b.txt': 'y\n' };

    expect(run(['--read-format=string', ...compact, '--read-from=a.txt',
      '--read-from=b.txt'], files).stdout).toBe('"x"\n"y"\n""\n');
  });

  test('takes each `--read-value` as one whole string', () => {
    expect(run(['--read-format=string', ...compact, '--read-value=a\nb', '--read-value=']))
      .toStrictEqual({ status: 0, stdout: '"a\\nb"\n""\n', stderr: '' });
  });

  test('reports invalid UTF-8 as a syntax error', () => {
    const result = run(['--read-format=string', ...compact, '--read-from=in.txt'],
      { 'in.txt': new Uint8Array([0x61, 0x0a, 0xff]) });

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(/^fvi: in\.txt:2:1: /);
  });
});

describe('--tty-color-palette=@<path>', () => {
  const ARGS = ['--no-read', '--write-format=compact',
    '--tty-color=on:ansi16'];

  test('reads the palette from the named file', () => {
    // The input has only one styled kind, the overridden `key`, so the
    // expectation does not depend on the default palettes.
    const files  = { 'p.fval': '{ key: { bold: null, color: "red" } }' };
    const result = run([...ARGS, '--tty-color-palette=@p.fval', '{ a: [] }'],
      files);

    expect(result).toStrictEqual({
      status: 0,
      stdout: '{\x1b[31ma\x1b[0m:[]}\n',
      stderr: ''
    });
  });

  test('accepts the `fval1:` prefix and a per-mode record in the file', () => {
    const files = {
      'p.fval': 'fval1: { light: { key: { bold: true, color: "green" } }, '
        + 'dark: { key: { bold: null, color: "red" } } }'
    };
    const result = run([...ARGS, '--tty-color-palette=@p.fval', '{ a: [] }'],
      files);

    expect(result.status).toBe(0);
    expect(result.stdout).toBe('{\x1b[1;32ma\x1b[0m:[]}\n');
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

describe('the output width', () => {
  // A border's top line is spaces across the whole output width.
  const ARGS = ['--no-read', '--write-format=compact', '--tty-color=on:ansi16',
    '--tty-color-palette={ border: { background: "white" } }'];

  /**
   * Finds the width a run rendered at, from its border's top line.
   *
   * @param {{ stdout: string }} result The result of the run.
   * @returns {number} The width.
   */
  function widthOf(result) {
    const line = result.stdout.split('\n')[0];
    const esc  = String.fromCharCode(0x1b);
    return line.replace(new RegExp(`${esc}\\[[0-9;]*m`, 'g'), '').length;
  }

  test.each`
    width
    ${'50'}
    ${'51'}
    ${'999'}
    ${'1000'}
  `('accepts `--tty-width=$width` and renders at it', ({ width }) => {
    const result = run([...ARGS, `--tty-width=${width}`, '1']);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(widthOf(result)).toBe(Number(width));
  });

  test.each`
    value
    ${'49'}
    ${'1001'}
    ${'0'}
    ${'-80'}
    ${'99999999999999999999'}
    ${'536870888'}
    ${'80.5'}
    ${'8e1'}
    ${'0x50'}
    ${'080'}
    ${' 80'}
    ${'eighty'}
    ${''}
  `('is a usage error for `--tty-width=$value`', ({ value }) => {
    const result = run([...ARGS, `--tty-width=${value}`, '1']);

    expect(result).toStrictEqual({
      status: 2,
      stdout: '',
      stderr: 'fvi: `--tty-width` needs an integer from 50 through 1000.\n'
        + 'Try `fvi --help`.\n'
    });
  });

  test('is a usage error for `--tty-width` with no value', () => {
    const result = run([...ARGS, '--tty-width', '1']);

    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/^fvi: `--tty-width` needs an integer /);
  });

  test.each`
    columns | width
    ${1}    | ${50}
    ${49}   | ${50}
    ${50}   | ${50}
    ${51}   | ${51}
    ${999}  | ${999}
    ${1000} | ${1000}
    ${1001} | ${1000}
    ${5000} | ${1000}
  `('clamps a terminal of $columns columns to $width', ({ columns, width }) => {
    const result = run([...ARGS, '1'], {}, {}, { isTTY: true, columns });

    expect(result.status).toBe(0);
    expect(widthOf(result)).toBe(width);
  });

  test.each`
    terminal
    ${{ isTTY: true, columns: null }}
    ${{ isTTY: true, columns: 0 }}
    ${{ isTTY: false, columns: 49 }}
    ${{ isTTY: false, columns: 120 }}
  `('renders at 80 with no width from a terminal: $terminal', ({ terminal }) => {
    const result = run([...ARGS, '1'], {}, {}, terminal);

    expect(result.status).toBe(0);
    expect(widthOf(result)).toBe(80);
  });

  test('takes `--tty-width` over the terminal\'s width', () => {
    const result = run([...ARGS, '--tty-width=60', '1'], {}, {},
      { isTTY: true, columns: 1001 });

    expect(widthOf(result)).toBe(60);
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
    ${'--write-format=debug:prefixed'} | ${'`debug` does not take the `prefixed` variant.'}
    ${'--read-format=fval'}          | ${'Unknown read format: `fval`.'}
    ${'--read-format=fval1:compact'} | ${'Unknown read-format variant: `compact`.'}
    ${'--read-format'}               | ${'`--read-format` needs a format.'}
  `('rejects `$option` as a usage error', ({ option, message }) => {
    const result = run([option, '--read-from=in.fval'], { 'in.fval': '1' });

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(`fvi: ${message}\nTry \`fvi --help\`.\n`);
  });
});

describe('globals', () => {
  test('is bound in every mode, as an instance tagged `core.Globals`', () => {
    const files = { 'in.fval': '1 2' };

    expect(run(['--read-from=in.fval', 'globals.type'], files).stdout)
      .toBe('@instance\n@instance\n');
    expect(run(['--read-from=in.fval', '--read-format=fval1:whole-file', 'globals.type'],
      { 'in.fval': '1' }).stdout).toBe('@instance\n');
    expect(run(['--read-value=1', 'globals.type']).stdout).toBe('@instance\n');
    expect(run(['--no-read', '--write-format=compact', 'globals.type; globals.tag; globals.payload.type'])
      .stdout).toBe('@instance\n@core.Globals\n@record\n');
    expect(run(['--no-read', 'globals.tag.string']).stdout)
      .toBe('"core.Globals"\n');
    expect(run(['--no-read', '--write-format=compact', 'globals.payload["args"]', 'x']).stdout)
      .toBe('["x"]\n');
  });

  test('has `.argv` as the host gave it, the program first', () => {
    const args   = ['--no-read', '--write-format=compact', 'globals.argv', 'x'];
    const result = run(args);

    expect(result).toStrictEqual(
      { status: 0, stdout: '["fvi","--no-read","--write-format=compact","globals.argv","x"]\n', stderr: '' });
  });

  test('has `.env` as a record of the environment variables', () => {
    const result = run(
      ['--no-read', '--write-format=compact', 'globals.env; globals.env["B"]'], {},
      { B: 'bee', A: 'ay' });

    expect(result.stdout).toBe('{A:"ay",B:"bee"}\n"bee"\n');
    expect(run(['--no-read', 'globals.env.type']).stdout).toBe('@record\n');
  });

  test('has `.args`: the arguments after the expression, options included', () => {
    expect(run(['--no-read', '--write-format=compact', 'globals.args']).stdout).toBe('[]\n');
    expect(run(['--no-read', '--write-format=compact', 'globals.args', 'a', '--b', '-', '1'])
      .stdout).toBe('["a","--b","-","1"]\n');
    expect(run(['--no-read', '--write-format=compact', '--', 'globals.args', '--no-read'])
      .stdout).toBe('["--no-read"]\n');
    expect(run(['--write-format=compact', '--read-value=1', 'globals.args; value', 'a']).stdout)
      .toBe('["a"]\n1\n');
  });

  test('has no `.args` without an expression argument', () => {
    expect(run(['--read-value=[1]', '--write-format=compact']).stdout).toBe('[1]\n');
  });

  test('translates the arguments per `--arg-format`', () => {
    const compact = (...args) =>
      run(['--no-read', '--write-format=compact', ...args, 'globals.args', '1', '[2]', 'fval1: "x"']);

    expect(compact().stdout).toBe('["1","[2]","fval1: \\"x\\""]\n');
    expect(compact('--arg-format=string').stdout).toBe('["1","[2]","fval1: \\"x\\""]\n');
    expect(compact('--arg-format=fval1').stdout).toBe('[1,[2],"x"]\n');
    expect(run(['--no-read', '--write-format=compact', '--arg-format=json', 'globals.args', '1', '[2]', '"x"'])
      .stdout).toBe('[1.,[2.],"x"]\n');
    expect(run(['--no-read', '--write-format=compact', '--arg-format=jsonc', 'globals.args', '1 // c'])
      .stdout).toBe('[1.]\n');
    expect(run(['--no-read', '--write-format=compact', '--arg-format=fvj1', 'globals.args', 'fvj1:{"/BigInt@1":"AQ"}'])
      .stdout).toBe('[1]\n');
  });

  test('is a usage error for an argument that does not parse, naming its position', () => {
    for (const [args, message] of [
      [['--arg-format=fval1', 'globals.args', '1', 'x'], 'argument #2:1:1: Unexpected word: `x`.'],
      [['--arg-format=fval1', 'globals.args', '1 2'], 'argument #1:1:3: Unexpected token `2`; expected end of input after the value.'],
      [['--arg-format=json', 'globals.args', '[1,]'], 'argument #1:1:4: Unexpected token `]`; expected a value.'],
      [['--arg-format=json', 'globals.args', '1 // c'], 'argument #1:1:3: Unexpected character: `/`.']
    ]) {
      const result = run(['--no-read', ...args]);
      expect(result.status).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe(`fvi: ${message}\nTry \`fvi --help\`.\n`);
    }
  });

  test('is a usage error for a malformed `--arg-format`', () => {
    for (const [arg, message] of [
      ['--arg-format', '`--arg-format` needs a format.'],
      ['--arg-format=', 'Unknown arg format: ``.'],
      ['--arg-format=bogus', 'Unknown arg format: `bogus`.'],
      ['--arg-format=fval1:compact', '`--arg-format` takes no variants: `fval1:compact`.'],
      ['--arg-format=string:multi', '`--arg-format` takes no variants: `string:multi`.']
    ]) {
      const result = run(['--no-read', arg, 'globals.args', '1']);
      expect(result.status).toBe(2);
      expect(result.stderr).toBe(`fvi: ${message}\nTry \`fvi --help\`.\n`);
    }
  });

  test('accepts `--arg-format` with no arguments', () => {
    expect(run(['--no-read', '--arg-format=json', '--write-format=compact', 'globals.args']))
      .toStrictEqual({ status: 0, stdout: '[]\n', stderr: '' });
  });

  test('writes as an instance in `debug`, and is refused by FVAL1 and FVJ1 (its tag) and JSON', () => {
    const written = run(['--no-read', '--write-format=debug:compact', 'globals'], {}, { A: 'x' });

    expect(written).toStrictEqual({
      status: 0,
      stdout: '#core.Globals{args:[],argv:["fvi","--no-read","--write-format=debug:compact","globals"],env:{A:"x"}}\n',
      stderr: ''
    });

    for (const [format, message] of [
      ['fval1', 'Cannot write the instance tag `core.Globals` as FVAL1.'],
      ['fvj1', 'Cannot write the instance tag `core.Globals` as FVJ1.'],
      ['json', 'Cannot write a value of type `instance` as JSON.'],
      ['jsonc', 'Cannot write a value of type `instance` as JSON.']
    ]) {
      const result = run(['--no-read', `--write-format=${format}`, '1.; globals']);
      expect(result.status).toBe(1);
      expect(result.stdout).not.toBe('');
      expect(result.stderr).toBe(`fvi: ${message}\n`);
    }
  });

  test('writes the same text in color in `debug` as without', () => {
    const plain  = run(['--no-read', '--write-format=debug', '--tty-color=off', 'globals']);
    const styled = run(['--no-read', '--write-format=debug', '--tty-color=on:ansi16', 'globals']);

    expect(plain.status).toBe(0);
    expect(styled.status).toBe(0);
    expect(styled.stdout).not.toBe(plain.stdout);
    expect(styled.stdout.replaceAll('\x1b', '').replace(/\[[0-9;]*m/g, ''))
      .toBe(plain.stdout.replace('--tty-color=off', '--tty-color=on:ansi16'));
  });

  test('hashes, as an instance', () => {
    const result = run(['--no-read', 'globals.hash.type']);

    expect(result).toStrictEqual({ status: 0, stdout: '@hash\n', stderr: '' });
  });

  test('requires `io.argv`', () => {
    expect(() => Fvi.run(['--no-read', '1'], { version: 'test', write: () => null }))
      .toThrow('io.argv');
  });
});

describe('--load-from', () => {
  const usage = (message) => ({
    status: 2, stdout: '', stderr: `fvi: ${message}\nTry \`fvi --help\`.\n`
  });

  test('loads the program from a file, every non-option argument an arg', () => {
    const files = {
      'prog.flan': 'value.type;\nglobals.args\n',
      'in.fval':  '[1]'
    };

    expect(run(['--load-from=prog.flan', '--read-from=in.fval',
      '--write-format=compact', 'a', '--b'], files))
      .toStrictEqual(
        { status: 0, stdout: '@array\n["a","--b"]\n', stderr: '' });
    expect(run(['--load-from=prog.flan', '--read-from=in.fval',
      '--write-format=compact', '--', '--a'], files))
      .toStrictEqual(
        { status: 0, stdout: '@array\n["--a"]\n', stderr: '' });
  });

  test('takes options after it, up to the first non-option', () => {
    const files = { 'prog.flan': 'globals.args' };

    expect(run(['--no-read', '--load-from=prog.flan', '--write-format=compact',
      'x', '--write-format=json'], files))
      .toStrictEqual(
        { status: 0, stdout: '["x","--write-format=json"]\n', stderr: '' });
  });

  test('satisfies `--no-read`, and combines with `--read-value` and `--arg-format`', () => {
    const prog = { 'prog.flan': 'value; globals.args' };

    expect(run(['--no-read', '--load-from=lit.flan',
      '--write-format=debug:compact'], { 'lit.flan': '#"Odd Tag"(1)' }))
      .toStrictEqual({ status: 0, stdout: '#"Odd Tag"(1)\n', stderr: '' });
    expect(run(['--read-value=1', '--arg-format=fval1', '--load-from=prog.flan',
      '--write-format=compact', '[2]'], prog))
      .toStrictEqual({ status: 0, stdout: '1\n[[2]]\n', stderr: '' });
    expect(run(['--no-read', '--load-from=prog.flan'], prog))
      .toStrictEqual(usage('Unbound variable: `value` '
        + '(there is no input with `--no-read`).'));
  });

  test('reports a program that does not parse at its place in the file', () => {
    expect(run(['--no-read', '--load-from=bad.flan'], { 'bad.flan': '1;\n[' }))
      .toStrictEqual(
        usage('Invalid expression: bad.flan:2:2: Expected a value.'));
  });

  test('is a usage error without a readable file, or with stdin', () => {
    expect(run(['--no-read', '--load-from=missing.flan']))
      .toStrictEqual(usage('--load-from: missing.flan: Cannot open file.'));
    expect(run(['--no-read', '--load-from=-']))
      .toStrictEqual(usage('`--load-from` cannot be read from stdin.'));
    expect(run(['--no-read', '--load-from']))
      .toStrictEqual(usage('`--load-from` needs a path.'));
    expect(run(['--load-from=a.flan', '--load-from=b.flan'],
      { 'a.flan': 'value', 'b.flan': 'value' }))
      .toStrictEqual(usage('`--load-from` cannot be repeated.'));
  });
});

describe('text longer than a string can be', () => {
  // The limit is lowered, as no test can make strings of the real length.
  const withMaxLength = (fn) => StringUtil._testing_withMaxLength(10, fn);
  const TEXT_TOO_LONG = 'Text too long: more than 10 UTF-16 code units.';

  test('is refused as a whole input read as one string', () => {
    withMaxLength(() => {
      const args = [
        '--read-format=string:whole-file', '--read-from=in.txt', 'value.length'
      ];

      expect(run(args, { 'in.txt': 'aaaaaaaaaa' }).stdout).toBe('10\n');
      expect(run(args, { 'in.txt': 'aaaaaaaaaaa' })).toStrictEqual({
        status: 1, stdout: '', stderr: `fvi: in.txt: ${TEXT_TOO_LONG}\n`
      });
    });
  });

  test('is refused as a line, after the lines before it', () => {
    withMaxLength(() => {
      const args = ['--read-format=string', '--read-from=in.txt'];

      expect(run(args, { 'in.txt': 'abc\naaaaaaaaaaa\nxyz' }))
        .toStrictEqual({
          status: 1, stdout: '"abc"\n',
          stderr: `fvi: in.txt: ${TEXT_TOO_LONG}\n`
        });
    });
  });

  test('is refused as a program, as a usage error', () => {
    withMaxLength(() => {
      expect(run(['--no-read', '--load-from=p.flan'], { 'p.flan': '1 ; 2 ; 3 ; 4' }))
        .toStrictEqual({
          status: 2, stdout: '',
          stderr: `fvi: --load-from: p.flan: ${TEXT_TOO_LONG}\nTry \`fvi --help\`.\n`
        });
    });
  });

  test('is refused as a token, as a syntax error at its start', () => {
    withMaxLength(() => {
      expect(run(['--read-from=in.fval'], { 'in.fval': '1 "aaaaaaaaa"' }))
        .toStrictEqual({
          status: 1, stdout: '1\n',
          stderr: 'fvi: in.fval:1:3: Token too long: more than 10 UTF-16 code units.\n'
        });
    });
  });

  test('cannot be written, and no part of the value is', () => {
    withMaxLength(() => {
      const args = ['--read-format=string', '--read-from=in.txt'];
      const tooLong = 'Cannot write the value: its text would be more than 10 UTF-16 code units.';

      // The second line is short enough to read, and its escape makes it
      // too long to write.
      for (const format of ['fval1', 'json', 'fvj1', 'debug']) {
        expect(run([...args, `--write-format=${format}`],
          { 'in.txt': 'abc\n\taaaaaaa\nxyz' })).toStrictEqual({
          status: 1,
          stdout: `${(format === 'fvj1') ? 'fvj1:' : ''}"abc"\n`,
          stderr: `fvi: in.txt: ${tooLong}\n`
        });
      }
    });
  });

  test('can be written when it is as long as a string can be', () => {
    withMaxLength(() => {
      expect(run(['--read-format=string', '--read-from=in.txt'],
        { 'in.txt': 'aaaaaaaa' }))
        .toStrictEqual({ status: 0, stdout: '"aaaaaaaa"\n', stderr: '' });
    });
  });
});

describe('a value nested too deep to write', () => {
  const deep = `${'['.repeat(512)}${']'.repeat(512)}`;

  test('is refused as the format writes it, after the values before it', () => {
    const tooDeep = 'Cannot write the value: nesting too deep: more than 512 levels.';

    // `[(value)]` nests the value read one level deeper: past the limit for
    // the second value.
    for (const format of ['fval1:compact', 'json:compact', 'fvj1']) {
      const prefix = (format === 'fvj1') ? 'fvj1:' : '';

      expect(run([`--write-format=${format}`, '--read-from=in.fval', '[(value)]'],
        { 'in.fval': `1.5\n${deep}\n2.5` })).toStrictEqual({
        status: 1,
        stdout: `${prefix}[1.5]\n`,
        stderr: `fvi: in.fval: ${tooDeep}\n`
      });
    }
  });

  test('is written in the `debug` form, which has no limit', () => {
    const result = run(
      ['--write-format=debug:compact', '--read-from=in.fval', '[(value)]'],
      { 'in.fval': `1.5\n${deep}\n2.5` });

    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`[1.5]\n[${deep}]\n[2.5]\n`);
  });
});
