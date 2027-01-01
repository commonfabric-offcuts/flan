/* global TextEncoder */

import { Exit, TtyOptions } from '@this/cli-common';
import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { FabricBoolean, FabricRecord, FabricSymbol } from '@this/data-model';
import { Flan } from '@this/flan';
import { Fvi } from '@this/fvi';
import { StringUtil, Utf8 } from '@this/util';
import { hostError } from 'flan-tester/unit/hostError.js';

/**
 * Makes the error of a file which cannot be opened, as a host's is.
 *
 * @param {string} code The host's error code.
 * @returns {Error} The error.
 */
function openError(code) {
  return Object.assign(new Error(`Cannot open file: ${code}.`), { code });
}

/**
 * Makes the controlling terminal of an I/O environment.
 *
 * @param {() => ?{ r: number, g: number, b: number }} queryBackground Gives
 *   its background color.
 * @returns {{ isPresent: () => boolean,
 *   queryBackground: () => ?{ r: number, g: number, b: number } }} The
 *   terminal.
 */
function terminalOf(queryBackground) {
  return { isPresent: () => true, queryBackground };
}

/**
 * Opens a file to write, as an I/O environment's `openOutput()` does, for
 * the tests which write no files: there is a file system, as a host has,
 * but no file can be opened to write.
 *
 * @returns {never} Never returns.
 * @throws {Error} Always.
 */
function openNoOutput() {
  throw openError('EACCES');
}

/**
 * Makes an input over bytes, as `Fvi.run()` opens one.
 *
 * @param {Uint8Array} bytes The bytes.
 * @param {?Error} [error] What a read throws once the bytes are given, as a
 *   host's input does for an I/O error; `null` (the default) to end there
 *   instead.
 * @returns {{ read: Function, close: Function }} The input.
 */
function inputOver(bytes, error = null) {
  let at = 0;

  return {
    read: (buffer) => {
      const count = Math.min(buffer.length, bytes.length - at);

      if ((count === 0) && (error !== null)) {
        throw error;
      }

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
 * @param {object} [files] The openable files, name to text (or bytes, or
 *   `{ text, error }` for an input whose read throws `error` after `text`).
 * @param {object} [env] The environment variables.
 * @param {{ isTTY: boolean, columns?: ?number, stderrIsTTY?: boolean,
 *   stderrColumns?: ?number,
 *   queryBackground?: () => ?{ r: number, g: number, b: number } }}
 *   [terminal] Whether stdout is a terminal, and the column count it
 *   reports; the same of stderr (none by default); and how the terminal
 *   answers for its background color (no answer by default).
 * @returns {{ status: number, stdout: string, stderr: string }} The result.
 */
function run(args, files = {}, env = {},
    terminal = { isTTY: false, columns: null }) {
  const out = { 1: [], 2: [] };
  const status = Fvi.run(args, {
    argv:            ['fvi', ...args],
    isTTY:           terminal.isTTY,
    columns:         terminal.columns ?? null,
    stderrIsTTY:     terminal.stderrIsTTY ?? false,
    stderrColumns:   terminal.stderrColumns ?? null,
    env,
    terminal:        (terminal.queryBackground === undefined)
      ? undefined
      : terminalOf(terminal.queryBackground),
    write:           (fd, text) => out[fd].push(text),
    openOutput:      openNoOutput,
    kindOf:          () => null,
    openSource:      (path) => {
      if (!Object.hasOwn(files, path)) {
        throw openError('ENOENT');
      }
      const content = files[path];

      if (Object.hasOwn(content, 'error')) {
        return inputOver(new TextEncoder().encode(content.text), content.error);
      }

      return inputOver(
        (typeof content === 'string') ? new TextEncoder().encode(content) : content);
    }
  });

  return { status, stdout: out[1].join(''), stderr: out[2].join('') };
}

/**
 * Makes a `--tty` option from the text of each option of its record.
 *
 * @param {object} parts The options, key to the text of its value.
 * @returns {string} The option.
 */
function ttyOption(parts) {
  const items = Object.entries(parts).map(([key, text]) => `${key}: ${text}`);

  return `--tty={ ${items.join(', ')} }`;
}

beforeAll(async () => {
  await Flan.init();
});

describe('variables', () => {
  test('binds `it` to each value read', () => {
    const result = run(
      ['--read-from=in.fval', '--write-format=compact', 'it.class.name; it'],
      { 'in.fval': '[1] "a"' });

    expect(result).toStrictEqual(
      { status: 0, stdout: '@Array\n[1]\n@String\n"a"\n', stderr: '' });
  });

  test('is a usage error for an unbound variable, naming the first in source order', () => {
    /** @type {Array<[string, string, number]>} */
    const cases = [
      ['foo', 'foo', 1],
      ['foo.length', 'foo', 1],
      ['(foo)', 'foo', 2],
      ['it; foo', 'foo', 5],
      ['bar; foo; it', 'bar', 1],
      ['(it["a"]).length; (x)[0]; y', 'x', 20],
      ['x; x; y', 'x', 1]
    ];

    for (const [expression, name, column] of cases) {
      const result = run(['--read-from=in.fval', expression], { 'in.fval': '[1]' });

      // A one-character name is located by its start alone.
      const endColumn = column + name.length - 1;
      const location  = (endColumn === column)
        ? `(program):1:${column}`
        : `(program):1:${column}-${endColumn}`;

      expect(result.status).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe(
        `${location}: Unbound variable: \`${name}\`.\n`);
    }
  });

  test('binds the standard global environment, with and without input', () => {
    const first = run(
      ['--no-read', '--write-format=debug:compact', 'stdout; intrinsics.iota()']);

    expect(first.status).toBe(0);
    expect(first.stderr).toBe('');
    expect(first.stdout).toMatch(/^#OutputStream\(stdout\)\n#Iota\(\d+\)\n$/);
    expect(run(['--read-from=in.fval', '--write-format=compact',
      '[it, stdout.iota :<: intrinsics.iota()]'], { 'in.fval': '7' }))
      .toStrictEqual({ status: 0, stdout: '[7,true]\n', stderr: '' });
  });

  test('is one vat for the whole run: the count goes on across input values', () => {
    const result = run(['--read-from=in.fval', '--write-format=compact',
      '[it, intrinsics.iota().sequence]; intrinsics.iota().sequence'], { 'in.fval': '"a" "b" "c"' });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');

    const values = result.stdout.trim().split('\n').map((s) => JSON.parse(s));
    const base   = values[0][1];

    expect(values).toStrictEqual([
      ['a', base], base + 1,
      ['b', base + 2], base + 3,
      ['c', base + 4], base + 5
    ]);
  });

  test('reports a failure of the engine after its source, with status 1', () => {
    const result =
      run(['--read-value=1', '--read-value=2', 'it == 2 ? (fn f(n) => f(n + 1))(0) : it']);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('1\n');
    expect(result.stderr)
      .toBe('(value #2): The engine failed: the stack overflowed.\n');
  });

  test('reports a result which is not data as the output format does', () => {
    expect(run(['--no-read', 'intrinsics.iota()'])).toStrictEqual({
      status: 1,
      stdout: '',
      stderr: 'Cannot write a value of class `Iota` as FVAL1.\n'
    });
    expect(run(['--no-read', '--write-format=fvj1', '[stdout]']).stderr)
      .toBe('Cannot write a value of class `OutputStream` as FVJ1.\n');
    expect(run(['--no-read', '--write-format=json', 'stdout']).stderr)
      .toBe('Cannot write a value of class `OutputStream` as JSON.\n');
  });

  test('keeps the reserved words as literals', () => {
    expect(run(['--no-read', '--write-format=compact', 'true.class.name; null.class.name; nan.class.name']))
      .toStrictEqual({ status: 0, stdout: '@Boolean\n@Null\n@Float\n', stderr: '' });
  });
});

describe('--no-read', () => {
  test('runs the program once, opening no source', () => {
    const result =
      run(['--no-read', '--write-format=compact', '[1, 2, 3].length; "a"']);

    expect(result).toStrictEqual({ status: 0, stdout: '3\n"a"\n', stderr: '' });
  });

  test('is a usage error for an expression which mentions `it`', () => {
    /** @type {Array<[string, number]>} */
    const cases = [['it', 1], ['[1].length; it.class.name', 13], ['(it)', 2]];

    for (const [expression, column] of cases) {
      const result = run(['--no-read', expression]);

      expect(result.status).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe(`(program):1:${column}-${column + 1}: `
        + 'Unbound variable: `it` (there is no input with `--no-read`).\n');
    }
  });

  test('is a usage error for any other variable, without the hint', () => {
    const result = run(['--no-read', '[1].length; foo']);

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('(program):1:13-15: Unbound variable: `foo`.\n');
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
      'fvi: Cannot combine `--read-from` with `--no-read`.\n'
      + 'Try `fvi --help`.\n');
  });

  test('is a usage error with `--read-value`', () => {
    const result = run(['--no-read', '--read-value=1', '1']);

    expect(result.status).toBe(2);
    expect(result.stderr).toBe(
      'fvi: Cannot combine `--read-value` with `--no-read`.\n'
      + 'Try `fvi --help`.\n');
  });

  test('accepts `--read-format`, variants included', () => {
    for (const format of ['fvj1', 'string:null-terminated', 'json:whole-file']) {
      const result = run(['--no-read', `--read-format=${format}`, '1']);

      expect(result).toStrictEqual({ status: 0, stdout: '1\n', stderr: '' });
    }
  });

  test('reports a failure of the engine as its message, with status 1', () => {
    const result = run(['--no-read', '1; (fn f(n) => f(n + 1))(0); 2']);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('1\n');
    expect(result.stderr).toBe('The engine failed: the stack overflowed.\n');
  });

  test('reports a runtime error with no source name', () => {
    const result = run(['--no-read', '1; [1][@x]; 2']);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('1\n');
    expect(result.stderr).toBe(
      '(program):1:4-10: Index must be an `Int`; got a value of class `Symbol`.\n');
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
      'in.fval:1:3: Unexpected token `2` after the value.\n');
  });

  test('applies `whole-file` to the other formats', () => {
    const files = { 'in.json': '[1] [2]', 'one.json': ' [1] ' };

    expect(run(['--read-format=json:whole-file', '--write-format=compact',
      '--read-from=one.json'], files).stdout).toBe('[1.0]\n');
    expect(run(['--read-format=jsonc:whole-file', '--read-from=in.json'], files)
      .status).toBe(1);
    expect(run(['--read-format=json', '--write-format=compact',
      '--read-from=in.json'], files).stdout).toBe('[1.0]\n[2.0]\n');
  });

  test('is a usage error for a repeated `--read-from` with `whole-file`', () => {
    const result = run(['--read-format=fval1:whole-file', '--read-from=a',
      '--read-from=b']);

    expect(result.status).toBe(2);
    expect(result.stderr).toBe(
      'fvi: Cannot repeat `--read-from` without the `multi` variant.\n'
      + 'Try `fvi --help`.\n');
  });

  test('is a usage error for variants with `--read-value`, the default included', () => {
    for (const format of ['fval1:multi', 'fval1:whole-file', 'string:null-separated']) {
      const result = run([`--read-format=${format}`, '--read-value=1']);

      expect(result.status).toBe(2);
      expect(result.stderr).toBe(
        'fvi: Cannot combine `--read-value` with `--read-format` variants.\n'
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

  test('reads a word beginning with one `-` as an option, before `--`', () => {
    expect(run(['-it']).stderr).toBe(
      'fvi: Unknown option: -i\nTry `fvi --help`.\n');
    expect(run(['--no-read', '--', '-1']).stdout).toBe('-1\n');
  });

  test('takes `--help` where it is, in order', () => {
    const before = run(['--bogus', '--help']);
    const after  = run(['--help', '--bogus']);

    expect(before.status).toBe(2);
    expect(before.stderr).toBe('fvi: Unknown option: --bogus\nTry `fvi --help`.\n');
    expect(after.status).toBe(0);
    expect(after.stdout).toMatch(/^fvi: Fabric Value Inspector\n/);
    expect(run(['--no-read', '--write-format=compact', 'args', '--help']).stdout)
      .toBe('["--help"]\n');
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
      argv:            ['fvi', ...fullArgs],
      isTTY:           false,
      columns:         null,
      env:             {},
      write:           (fd, text) => events.push(`${fd}: ${text}`),
      openOutput:      openNoOutput,
      kindOf:          () => null,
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
          '2: in.txt:3:1: Unmatched `]`.\n'
        ]
      });

    expect(runLogged(['--no-read', ...compact, '1; 2; [1][@x]; 3']))
      .toStrictEqual({
        status: 1,
        events: [
          '1: 1\n2\n',
          '2: (program):1:7-13: Index must be an `Int`; got a value of class `Symbol`.\n'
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

  test('counts a batch in bytes of UTF-8', () => {
    // Each result is seven bytes, and six characters: `"aéb"` and a newline. So
    // the characters of all of them would fit in one batch.
    const count  = 10_000;
    const values = Array.from({ length: count }, () => '--read-value="aéb"');
    const result = runLogged([...compact, ...values]);
    const sizes  = result.events.map(
      (e) => Utf8.encode(e.slice('1: '.length)).length);

    expect(result.status).toBe(0);
    expect(count * 6).toBeLessThan(Fvi.OUTPUT_BUFFER_SIZE);

    const first = Math.ceil(Fvi.OUTPUT_BUFFER_SIZE / 7) * 7;

    expect(sizes).toStrictEqual([first, (count * 7) - first]);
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
      argv: ['fvi', ...args], isTTY: false, columns: null,
      env: {},
      write:           (fd, chunk) => out[fd].push(chunk),
      openOutput:      openNoOutput,
      kindOf:          () => null,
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
    ${'newline-terminated'} | ${'a\n'}          | ${'"a\\n"\n'}
    ${'newline-terminated'} | ${'a\nb\n'}       | ${'"a\\n"\n"b\\n"\n'}
    ${'newline-terminated'} | ${'\n\n'}         | ${'"\\n"\n"\\n"\n'}
    ${'newline-terminated'} | ${'a\r\nb\r'}     | ${'"a\\r\\n"\n"b\\r"\n'}
    ${'newline-terminated'} | ${'x\ny\rz\r\n'}  | ${'"x\\n"\n"y\\r"\n"z\\r\\n"\n'}
    ${'newline-terminated'} | ${'\r\r\n\n\r'}   | ${'"\\r"\n"\\r\\n"\n"\\n"\n"\\r"\n'}
    ${'null-separated'}     | ${''}             | ${'""\n'}
    ${'null-separated'}     | ${'a\u0000b\n'}   | ${'"a"\n"b\\n"\n'}
    ${'null-separated'}     | ${'a\u0000'}      | ${'"a"\n""\n'}
    ${'null-terminated'}    | ${'a\u0000b\u0000'} | ${'"a\\u{0}"\n"b\\u{0}"\n'}
    ${'null-terminated'}    | ${'\u0000'}       | ${'"\\u{0}"\n'}
    ${'null-terminated'}    | ${'a\r\n\u0000'}  | ${'"a\\r\\n\\u{0}"\n'}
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
    variant                 | text              | stdout
    ${'newline-terminated'} | ${'a'}            | ${'"a"\n'}
    ${'newline-terminated'} | ${'a\nbc'}        | ${'"a\\n"\n"bc"\n'}
    ${'newline-terminated'} | ${'a\r\nb'}       | ${'"a\\r\\n"\n"b"\n'}
    ${'newline-terminated'} | ${'a\rb'}         | ${'"a\\r"\n"b"\n'}
    ${'newline-terminated'} | ${'x\ny\rz\r\nq'} | ${'"x\\n"\n"y\\r"\n"z\\r\\n"\n"q"\n'}
    ${'null-terminated'}    | ${'a\u0000b'}     | ${'"a\\u{0}"\n"b"\n'}
    ${'null-terminated'}    | ${'a\nb'}         | ${'"a\\nb"\n'}
  `('reads text after the last terminator of $text as a final string with `$variant`', ({ variant, text, stdout }) => {
    const args = [`--read-format=string:${variant}`, ...compact];

    expect(run([...args, '--read-from=in.txt'], { 'in.txt': text }))
      .toStrictEqual({ status: 0, stdout, stderr: '' });
    expect(runByteWise(args, text))
      .toStrictEqual({ status: 0, stdout, stderr: '' });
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

  test('reports invalid UTF-8 as a syntax error, after the strings before it', () => {
    const result = run(['--read-format=string', ...compact, '--read-from=in.txt'],
      { 'in.txt': new Uint8Array([0x61, 0x0a, 0xff]) });

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('"a"\n');
    expect(result.stderr).toMatch(/^in\.txt:2:1: /);
  });
});

describe('--tty', () => {
  const ARGS = ['--no-read', '--write-format=compact'];

  test('takes a record of options', () => {
    // The input has only one styled kind, the overridden `key`, so the
    // expectation does not depend on the default palettes.
    const result = run([...ARGS, ttyOption({
      color:            '@ansi16',
      paletteOverrides: '{ key: { bold: null, color: "red" } }'
    }), '{ a: [] }']);

    expect(result).toStrictEqual({
      status: 0,
      stdout: '{\x1b[31ma\x1b[0m:[]}\n',
      stderr: ''
    });
  });

  test('takes every option as optional, and an empty record', () => {
    for (const record of ['{}', '{ color: @auto }', '{ colorMode: @dark }',
      '{ width: @auto }', '{ paletteOverrides: {} }']) {
      expect(run([...ARGS, `--tty=${record}`, '[1]']))
        .toStrictEqual({ status: 0, stdout: '[1]\n', stderr: '' });
    }
  });

  test.each`
    color          | sequence
    ${'@ansi16'}   | ${'\x1b[34m'}
    ${'@xterm256'} | ${'\x1b[38;5;4m'}
    ${'@rgb'}      | ${'\x1b[38;2;0;0;238m'}
  `('colors at the depth `color: $color` names, terminal or not', ({ color, sequence }) => {
    for (const isTTY of [false, true]) {
      const result = run([...ARGS, ttyOption({ color, width: '@none' }), '1'],
        {}, {}, { isTTY, columns: 80 });

      expect(result.stdout).toBe(`${sequence}1\x1b[0m\n`);
    }
  });

  test('does not color with `color: @none`, on a terminal too', () => {
    const result = run([...ARGS, ttyOption({ color: '@none' }), '1'], {},
      { COLORTERM: 'truecolor' }, { isTTY: true, columns: 80 });

    expect(result).toStrictEqual({ status: 0, stdout: '1\n', stderr: '' });
  });

  test('colors by `color: @auto` only on a terminal, at the detected depth', () => {
    const args = [...ARGS, ttyOption({ color: '@auto', width: '@none' }), '1'];
    const term = { isTTY: true, columns: 80 };

    expect(run(args).stdout).toBe('1\n');
    expect(run(args, {}, {}, term).stdout).toBe('\x1b[34m1\x1b[0m\n');
    expect(run(args, {}, { TERM: 'xterm-256color' }, term).stdout)
      .toBe('\x1b[38;5;4m1\x1b[0m\n');
    expect(run(args, {}, { COLORTERM: 'truecolor' }, term).stdout)
      .toBe('\x1b[38;2;0;0;238m1\x1b[0m\n');
    expect(run(args, {}, { NO_COLOR: '1' }, term).stdout).toBe('1\n');
    expect(run(args, {}, { TERM: 'dumb' }, term).stdout).toBe('1\n');
  });

  test('picks the default palette by `colorMode`', () => {
    const light = run([...ARGS, ttyOption({ color: '@rgb', colorMode: '@light' }), '1']);
    const dark  = run([...ARGS, ttyOption({ color: '@rgb', colorMode: '@dark' }), '1']);
    const auto  = run([...ARGS, ttyOption({ color: '@rgb', colorMode: '@auto' }), '1']);

    expect(light.stdout).toBe('\x1b[38;2;0;0;238m1\x1b[0m\n');
    expect(dark.stdout).toBe('\x1b[38;2;132;132;224m1\x1b[0m\n');
    expect(auto.stdout).toBe(light.stdout);
  });

  test('lays a per-mode record of overrides over the palette of its mode', () => {
    const overrides = '{ light: { key: { bold: true, color: "green" } }, '
      + 'dark: { key: { bold: null, color: "red" } } }';
    const light = run([...ARGS,
      ttyOption({ color: '@ansi16', paletteOverrides: overrides }), '{ a: [] }']);
    const dark  = run([...ARGS, ttyOption({
      color: '@ansi16', colorMode: '@dark', paletteOverrides: overrides
    }), '{ a: [] }']);

    expect(light.stdout).toBe('{\x1b[1;32ma\x1b[0m:[]}\n');
    expect(dark.stdout).toBe('{\x1b[31ma\x1b[0m:[]}\n');
  });

  describe('`--tty=none`', () => {
    test('means no color and no layout, on a terminal too', () => {
      const long   = `"${'x'.repeat(200)}"`;
      const result = run([...ARGS, '--tty=none', long], {},
        { COLORTERM: 'truecolor' }, { isTTY: true, columns: 60 });

      expect(result).toStrictEqual(
        { status: 0, stdout: `${long}\n`, stderr: '' });
    });

    test('asks nothing of the terminal', () => {
      let   asked  = 0;
      const out    = [];
      const status = Fvi.run([...ARGS, '--tty=none', '1'], {
        argv:            ['fvi'],
        isTTY:           true,
        columns:         80,
        env:             {},
        terminal:        terminalOf(() => {
          asked++;
          return null;
        }),
        write:           (fd_unused, text) => out.push(text),
        openOutput:      openNoOutput,
        kindOf:          () => null,
        openSource:      () => {
          throw openError('ENOENT');
        }
      });

      expect(status).toBe(0);
      expect(out.join('')).toBe('1\n');
      expect(asked).toBe(0);
    });

    test('is what `{ color: @none, width: @none }` is', () => {
      const long = `"${'x'.repeat(200)}"`;
      const term = { isTTY: true, columns: 60 };

      expect(run([...ARGS, ttyOption({ color: '@none', width: '@none' }), long],
        {}, {}, term))
        .toStrictEqual(run([...ARGS, '--tty=none', long], {}, {}, term));
    });
  });

  describe('`--tty=@<path>`', () => {
    test('reads the record from the named file', () => {
      const files  = {
        'p.fval': '{ color: @ansi16, '
          + 'paletteOverrides: { key: { bold: null, color: "red" } } }'
      };
      const result = run([...ARGS, '--tty=@p.fval', '{ a: [] }'], files);

      expect(result).toStrictEqual({
        status: 0,
        stdout: '{\x1b[31ma\x1b[0m:[]}\n',
        stderr: ''
      });
    });

    test('accepts the `fval1:` prefix in the file', () => {
      const files  = { 'p.fval': 'fval1: { color: @ansi16, width: @none }' };
      const result = run([...ARGS, '--tty=@p.fval', '1'], files);

      expect(result.status).toBe(0);
      expect(result.stdout).toBe('\x1b[34m1\x1b[0m\n');
    });

    test('does not accept stdin', () => {
      const result = run([...ARGS, '--tty=@-', '1'], { '-': '{}' });

      expect(result).toStrictEqual({
        status: 2,
        stdout: '',
        stderr: 'fvi: Cannot read `--tty` from stdin.\nTry `fvi --help`.\n'
      });
    });

    test('is a usage error naming a file that cannot be opened', () => {
      const result = run([...ARGS, '--tty=@nope.fval', '1']);

      expect(result.status).toBe(2);
      expect(result.stderr).toBe(
        'fvi: --tty: nope.fval: Cannot open file: ENOENT.\nTry `fvi --help`.\n');
    });

    test('is a usage error naming a file whose contents are not the record',
      () => {
        const cases = [
          ['{ paletteOverrides: { string: 7 } }', 'bad.fval'],
          ['[1, 2]', 'list.fval'],
          ['{ a: 1', 'cut.fval'],
          ['{} {}', 'two.fval'],
          ['none', 'word.fval']
        ];

        for (const [text, name] of cases) {
          const result = run([...ARGS, `--tty=@${name}`, '1'], { [name]: text });

          expect(result.status).toBe(2);
          expect(result.stdout).toBe('');
          expect(result.stderr).toMatch(
            new RegExp(`^fvi: --tty: ${name}(:\\d+:\\d+)?: .+\\nTry `));
        }
      });

    test('is a usage error naming a file that is not UTF-8', () => {
      const result = run([...ARGS, '--tty=@bin.fval', '1'],
        { 'bin.fval': new Uint8Array([0x7b, 0xff, 0x7d]) });

      expect(result.status).toBe(2);
      expect(result.stderr).toBe('fvi: --tty: bin.fval:1:2: '
        + 'Invalid UTF-8 byte sequence at byte 1.\nTry `fvi --help`.\n');
    });

    test('gives the inline form the same error without a file name', () => {
      const record  = '{ paletteOverrides: { string: 7 } }';
      const result  = run([...ARGS, `--tty=${record}`, '1']);
      const viaFile =
        run([...ARGS, '--tty=@p.fval', '1'], { 'p.fval': record });

      expect(result.status).toBe(2);
      expect(viaFile.stderr)
        .toBe(result.stderr.replace('--tty: ', '--tty: p.fval: '));
    });
  });

  test.each`
    record                                 | message
    ${'[1]'}                               | ${'The tty options must be a `Record`; got a value of class `Array`.'}
    ${'"none"'}                            | ${'The tty options must be a `Record`; got a value of class `String`.'}
    ${'{ colour: @ansi16 }'}               | ${'Unknown tty option: `colour`.'}
    ${'{ palette: {} }'}                   | ${'Unknown tty option: `palette`.'}
    ${'{ color: "ansi16" }'}               | ${'The tty option `color` must be a `Symbol`; got a value of class `String`.'}
    ${'{ color: null }'}                   | ${'The tty option `color` must be a `Symbol`; got a value of class `Null`.'}
    ${'{ color: @on }'}                    | ${'Unknown tty color: `on`.'}
    ${'{ color: @off }'}                   | ${'Unknown tty color: `off`.'}
    ${'{ color: @ANSI16 }'}                | ${'Unknown tty color: `ANSI16`.'}
    ${'{ colorMode: "dark" }'}             | ${'The tty option `colorMode` must be a `Symbol`; got a value of class `String`.'}
    ${'{ colorMode: @dim }'}               | ${'Unknown tty color mode: `dim`.'}
    ${'{ width: "80" }'}                   | ${'The tty option `width` must be an `Int` or a `Symbol`; got a value of class `String`.'}
    ${'{ width: 80.0 }'}                    | ${'The tty option `width` must be an `Int` or a `Symbol`; got a value of class `Float`.'}
    ${'{ width: @unlimited }'}             | ${'Unknown tty width: `unlimited`.'}
    ${'{ width: @None }'}                  | ${'Unknown tty width: `None`.'}
    ${'{ paletteOverrides: [] }'}          | ${'The tty option `paletteOverrides` must be a `Record`; got a value of class `Array`.'}
    ${'{ paletteOverrides: { florp: {} } }'} | ${'The tty option `paletteOverrides` must be a palette record or a per-mode record: Unknown span kind: `florp`.'}
  `('is a usage error for `--tty=$record`', ({ record, message }) => {
    expect(run([...ARGS, `--tty=${record}`, '1'])).toStrictEqual({
      status: 2,
      stdout: '',
      stderr: `fvi: --tty: ${message}\nTry \`fvi --help\`.\n`
    });
  });

  test('is a usage error for text which is not one value', () => {
    for (const text of [' ', '{', '{} {}', 'auto', '@none']) {
      const result = run([...ARGS, `--tty=${text}`, '1']);

      expect(result.status).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toMatch(/^fvi: --tty: .+\nTry `fvi --help`\.\n$/);
    }
  });

  test('is a usage error with no value or an empty one, and when given twice', () => {
    expect(run([...ARGS, '--tty', '1']).stderr)
      .toBe('fvi: `--tty` needs a record.\nTry `fvi --help`.\n');
    expect(run([...ARGS, '--tty=', '1']).stderr)
      .toBe('fvi: `--tty` needs a record.\nTry `fvi --help`.\n');
    expect(run([...ARGS, '--tty={}', '--tty=none', '1'])).toStrictEqual({
      status: 2,
      stdout: '',
      stderr: 'fvi: Cannot repeat `--tty`.\nTry `fvi --help`.\n'
    });
  });

  test.each`
    option
    ${'--tty-color=on'}
    ${'--tty-color-mode=dark'}
    ${'--tty-color-palette={}'}
    ${'--tty-width=80'}
  `('does not take `$option`', ({ option }) => {
    expect(run([...ARGS, option, '1']).stderr)
      .toBe(`fvi: Unknown option: ${option}\nTry \`fvi --help\`.\n`);
  });
});

describe('the output width', () => {
  // A border's top line is spaces across the whole output width.
  const ARGS   = ['--no-read', '--write-format=compact'];
  const BORDER = '{ border: { background: "white" } }';

  /**
   * Makes the `--tty` option for a bordered, colored rendering.
   *
   * @param {object} [parts] More options, as {@link ttyOption} takes them.
   * @returns {string} The option.
   */
  function bordered(parts = {}) {
    return ttyOption({ color: '@ansi16', paletteOverrides: BORDER, ...parts });
  }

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
    ${'1000'}
    ${'9999'}
    ${'10000'}
  `('accepts `width: $width` and renders at it', ({ width }) => {
    const result = run([...ARGS, bordered({ width }), '1']);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(widthOf(result)).toBe(Number(width));
  });

  test.each`
    value
    ${'49'}
    ${'10001'}
    ${'0'}
    ${'-80'}
    ${'99999999999999999999'}
    ${'9007199254740993'}
    ${'536870888'}
  `('is a usage error for `width: $value`', ({ value }) => {
    const result = run([...ARGS, bordered({ width: value }), '1']);

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(new RegExp(
      '^fvi: --tty: The tty option `width` must be an integer from 50 '
      + `through 10000, \`@none\`, or \`@auto\`; got ${value}\\.\\n`
      + 'Try `fvi --help`\\.\\n$'));
  });

  test.each`
    columns  | width
    ${1}     | ${50}
    ${49}    | ${50}
    ${50}    | ${50}
    ${51}    | ${51}
    ${999}   | ${999}
    ${10000} | ${10000}
    ${10001} | ${10000}
    ${50000} | ${10000}
  `('clamps a terminal of $columns columns to $width', ({ columns, width }) => {
    for (const parts of [{}, { width: '@auto' }]) {
      const result =
        run([...ARGS, bordered(parts), '1'], {}, {}, { isTTY: true, columns });

      expect(result.status).toBe(0);
      expect(widthOf(result)).toBe(width);
    }
  });

  test.each`
    terminal
    ${{ isTTY: true, columns: null }}
    ${{ isTTY: true, columns: 0 }}
  `('renders at 80 for a terminal that reports no width: $terminal', ({ terminal }) => {
    const result = run([...ARGS, bordered(), '1'], {}, {}, terminal);

    expect(result.status).toBe(0);
    expect(widthOf(result)).toBe(80);
  });

  test.each`
    terminal
    ${{ isTTY: false, columns: 49 }}
    ${{ isTTY: false, columns: 120 }}
  `('is a usage error for a border when the output is not a terminal: $terminal', ({ terminal }) => {
    const result = run([...ARGS, bordered(), '1'], {}, {}, terminal);

    expect(result).toStrictEqual({
      status: 2,
      stdout: '',
      stderr: 'fvi: --tty: Cannot use a `border` palette entry without a '
        + 'tty option `width` of a number of columns when the output is '
        + 'not a terminal.\n'
        + 'Try `fvi --help`.\n'
    });
  });

  describe('with no limit', () => {
    // No border: a right margin with a background, which pads each line
    // through a limited width.
    const MARGIN = '{ rightMargin: { background: "white" } }';
    const LONG   = `"${'x'.repeat(2000)}"`;
    const WHOLE  = `\x1b[32m${LONG}\x1b[0m\n`;

    /**
     * Makes the `--tty` option for a colored rendering with a right margin.
     *
     * @param {object} [parts] More options, as {@link ttyOption} takes them.
     * @returns {string} The option.
     */
    function margined(parts = {}) {
      return ttyOption({ color: '@ansi16', paletteOverrides: MARGIN, ...parts });
    }

    test('neither wraps nor pads with `width: @none`', () => {
      const result = run([...ARGS, margined({ width: '@none' }), LONG], {}, {},
        { isTTY: true, columns: 60 });

      expect(result).toStrictEqual({ status: 0, stdout: WHOLE, stderr: '' });
    });

    test('neither wraps nor pads when the output is not a terminal', () => {
      const result = run([...ARGS, margined(), LONG], {}, {},
        { isTTY: false, columns: 60 });

      expect(result).toStrictEqual({ status: 0, stdout: WHOLE, stderr: '' });
    });

    test('wraps and pads at `width` when the output is not a terminal', () => {
      const result = run([...ARGS, margined({ width: '60' }), '"x"'], {}, {},
        { isTTY: false, columns: null });

      expect(result.stdout)
        .toBe(`\x1b[32m"x"\x1b[0m\x1b[47m${' '.repeat(57)}\x1b[0m\n`);
    });

    test.each`
      palette
      ${'{ border: { background: "white" } }'}
      ${'{ border: {} }'}
      ${'{ border: { background: null } }'}
      ${'{ light: { border: {} } }'}
      ${'{ dark: { border: {} }, light: { string: { bold: true } } }'}
    `('is a usage error for `width: @none` with the overrides $palette', ({ palette }) => {
      const want = {
        status: 2,
        stdout: '',
        stderr: 'fvi: --tty: Cannot use a `border` palette entry without a '
          + 'tty option `width` of a number of columns or `@auto`.\n'
          + 'Try `fvi --help`.\n'
      };

      expect(run(['--no-read',
        ttyOption({ paletteOverrides: palette, width: '@none' }), '1']))
        .toStrictEqual(want);
      expect(run(['--no-read', ttyOption({
        color: '@none', colorMode: '@dark', paletteOverrides: palette,
        width: '@none'
      }), '1'])).toStrictEqual(want);
    });

    test('accepts `width: @none` with overrides that have no `border`', () => {
      const result = run(['--no-read', ttyOption({
        color:            '@none',
        paletteOverrides: '{ light: { string: { bold: true } } }',
        width:            '@none'
      }), '1']);

      expect(result).toStrictEqual({ status: 0, stdout: '1\n', stderr: '' });
    });
  });

  test('takes `width` over the terminal\'s width', () => {
    const result = run([...ARGS, bordered({ width: '60' }), '1'], {}, {},
      { isTTY: true, columns: 1001 });

    expect(widthOf(result)).toBe(60);
  });

  describe('for plain results', () => {
    const LONG = `"${'0123456789'.repeat(12)}"`;

    test('lays them out at a terminal\'s width, with no escape sequence', () => {
      for (const env of [{ NO_COLOR: '1' }, { TERM: 'dumb' }]) {
        const result =
          run([...ARGS, LONG], {}, env, { isTTY: true, columns: 60 });
        const lines  = result.stdout.split('\n');

        expect(result.status).toBe(0);
        expect(result.stdout).not.toContain('\x1b');
        expect(lines).toHaveLength(4);
        expect(lines[0]).toBe(`${LONG.slice(0, 59)}\\`);
        expect(lines[1]).toBe(`${LONG.slice(59, 118)}\\`);
        expect(lines[2]).toBe(LONG.slice(118));
      }
    });

    test('lays them out with `color: @none` and a `width`, terminal or not', () => {
      for (const isTTY of [false, true]) {
        const result = run([...ARGS, ttyOption({ color: '@none', width: '50' }), LONG],
          {}, {}, { isTTY, columns: 200 });

        expect(result.stdout.split('\n')[0]).toBe(`${LONG.slice(0, 49)}\\`);
        expect(result.stdout).not.toContain('\x1b');
      }
    });

    test('does not lay them out off a terminal, or with `width: @none`', () => {
      const whole = { status: 0, stdout: `${LONG}\n`, stderr: '' };

      expect(run([...ARGS, LONG])).toStrictEqual(whole);
      expect(run([...ARGS, ttyOption({ width: '@none' }), LONG], {},
        { NO_COLOR: '1' }, { isTTY: true, columns: 60 })).toStrictEqual(whole);
    });

    test('writes no right margin and no border, whatever the overrides', () => {
      const result = run([...ARGS, ttyOption({
        color:            '@none',
        paletteOverrides: '{ border: {}, rightMargin: { background: "red" } }',
        width:            '50'
      }), '1']);

      expect(result).toStrictEqual({ status: 0, stdout: '1\n', stderr: '' });
    });
  });
});

/**
 * Gets the text of a program's call which writes a value to a stream with
 * resolved print options, as `fvi` writes a result: the call of the
 * `write()` of the data format the options name, with the rest of the
 * options as its keyword arguments.
 *
 * @param {string} stream The stream's name.
 * @param {string} value The value's text.
 * @param {import('@this/data-model').FabricRecord} record The options.
 * @returns {string} The program text, which imports what it uses.
 */
const writeCall = (stream, value, record) => {
  const format   = /** @type {*} */ (record.getElseNull('format')).string;
  const keywords = [...record.entries()]
    .filter(([key]) => (key !== 'format'))
    .map(([key, v]) =>
      `, ${key}: ${Fval1Stringifier.stringify(v, Fval1Stringifier.COMPACT)}`)
    .join('');

  // The program is given inline, so the command-line prelude imports the
  // stream, and `dataFormats`, the data formats' namespace.
  return `dataFormats.${format}.write(${stream}, ${value}${keywords})`;
};

describe('results and a data format\'s `write()`', () => {
  // What `fvi` writes for a result is what a program gets by calling a data
  // format's `write()` with the options the run resolved: the two go through
  // one printer. Here the resolved options come from `TtyOptions`, as `flan`
  // gets its own, and are handed to a second run as a program's own. The second
  // run is given the other `--incremental-writes` mode, which a printed value
  // does not go by: its options say how it is written.
  const VALUES = '{ a: [1, 2.5, "x", @sym, null, true], '
    + `b: "${'long '.repeat(30)}", c: #0x[00ff], d: [] }`
    + ' "two\\nlines" [[[]]] 7';

  /**
   * Runs `fvi` over {@link VALUES} twice: with the options under test, and
   * with `--tty=none` and a program which prints each value with the options
   * the first run resolves.
   *
   * @param {string} writeFormat The `--write-format` value.
   * @param {TtyOptions} options The tty options.
   * @param {string} ttyArg The same options, as the `--tty` option.
   * @param {string} mode The `--incremental-writes` mode, `on` or `off`.
   * @param {{ isTTY: boolean, columns: ?number }} terminal The terminal.
   * @returns {{ results: object, printed: object,
   *   record: import('@this/data-model').FabricRecord }} The two outcomes,
   *   and the options the first run resolves.
   */
  function bothWays(writeFormat, options, ttyArg, mode, terminal) {
    const record = resolved(writeFormat, options, mode, terminal);
    const files   = { 'in.fval': VALUES };
    const common  = ['--read-from=in.fval'];
    const results = run([...common, `--incremental-writes=${mode}`,
      `--write-format=${writeFormat}`, ttyArg], files, {}, terminal);
    const printed = run([...common, `--incremental-writes=${otherMode(mode)}`,
      '--tty=none', '--write-format=fvj1',
      writeCall('stdout', 'it', record)],
    files, {}, terminal);

    return { results, printed, record };
  }

  /**
   * Gets the other of the two `--incremental-writes` modes `on` and `off`.
   *
   * @param {string} mode One of them.
   * @returns {string} The other.
   */
  const otherMode = (mode) => ((mode === 'on') ? 'off' : 'on');

  /**
   * Resolves options as `fvi` does for a run, into a record of print options
   * which names the format (see {@link writeCall}).
   *
   * @param {string} writeFormat The `--write-format` value.
   * @param {TtyOptions} tty The `--tty` options.
   * @param {string} mode The `--incremental-writes` mode.
   * @param {{ isTTY: boolean, columns: ?number }} terminal The terminal.
   * @returns {import('@this/data-model').FabricRecord} The record.
   */
  function resolved(writeFormat, tty, mode, terminal) {
    const facts = { ...terminal, env: {}, queryBackground: () => null };
    const [format, variantText = ''] = writeFormat.split(':');
    const variants = variantText.split(',');
    const layout   = variants.includes('compact') ? 'compact' : 'indented';

    return new FabricRecord([
      ...tty.printOptions(facts).entries(),
      ['format', new FabricSymbol(format)],
      ...((format === 'fvj1') ? [] : [['layout', new FabricSymbol(layout)]]),
      ...(variants.includes('prefixed')
        ? [['prefixed', FabricBoolean.TRUE]]
        : []),
      ['incrementalWrites', FabricBoolean.from(mode === 'on')]
    ]);
  }

  const FORMATS = ['fval1', 'fval1:compact', 'fval1:prefixed',
    'fval1:compact,prefixed', 'fvj1', 'debug', 'debug:compact'];
  /**
   * @type {Array<[string, string,
   * { isTTY: boolean, columns: ?number }]>}
   */
  const CASES   = [
    ['defaults off a terminal', '{}',
      { isTTY: false, columns: null }],
    ['defaults on a terminal', '{}',
      { isTTY: true, columns: 64 }],
    ['plain at a width',
      '{ color: @none, width: 50 }', { isTTY: false, columns: null }],
    ['a depth and a width',
      '{ color: @rgb, colorMode: @dark, width: 50 }',
      { isTTY: false, columns: null }],
    ['overrides with a border and a right margin',
      '{ color: @xterm256, width: 56, paletteOverrides: { '
        + 'border: { background: "white" }, '
        + 'rightMargin: { background: "#eee" }, string: null, '
        + 'key: { bold: null, color: "red" } } }',
      { isTTY: false, columns: null }]
  ];

  for (const [what, tty, terminal] of CASES) {
    const options = TtyOptions.fromValue(Fval1Parser.parseOne(tty));
    const ttyArg  = `--tty=${tty}`;

    describe(what, () => {
      test.each(FORMATS)('prints `%s` results as a data format\'s `write()` would', (format) => {
        for (const mode of ['on', 'off']) {
          const { results, printed, record } =
            bothWays(format, options, ttyArg, mode, terminal);

          expect(record.getElseNull('incrementalWrites')
            ?.equals(FabricBoolean.TRUE)).toBe(mode === 'on');
          expect(results.status).toBe(0);
          expect(results.stdout).not.toBe('');
          expect(printed).toStrictEqual(results);
        }
      });
    });
  }

  test('prints JSON results as a data format\'s `write()` would', () => {
    const files = { 'in.json': '{"a": [1.5, "x", null, true]} "two\\nlines"' };

    for (const format of ['json', 'json:compact', 'jsonc', 'jsonc:prefixed']) {
      const options = TtyOptions.fromValue(
        Fval1Parser.parseOne('{ color: @ansi16, width: 50 }'));
      const record  =
        resolved(format, options, 'off', { isTTY: false, columns: null });
      const common  = ['--read-format=json', '--read-from=in.json'];
      const results = run([...common, `--write-format=${format}`,
        '--tty={ color: @ansi16, width: 50 }'], files);
      const printed = run([...common, '--tty=none', '--write-format=fvj1',
        writeCall('stdout', 'it', record)],
      files);

      expect(results.status).toBe(0);
      expect(printed).toStrictEqual(results);
    }
  });

  test('prints a value to where the results go as a result is written', () => {
    // A value which cannot be written: with `--incremental-writes=on`, what
    // is made of it is written; and so it is for a printed value with the
    // option `incrementalWrites`, whatever the run's mode is.
    const args = ['--no-read', '--tty=none', '--write-format=fval1'];

    for (const mode of ['on', 'off']) {
      const result  = run([...args, `--incremental-writes=${mode}`, '[1, stdout]']);
      const printed = run([...args, `--incremental-writes=${otherMode(mode)}`,
        'import { fval1 } from core:dataFormats; '
        + 'fval1.write(stdout, [1, stdout], '
        + `incrementalWrites: ${mode === 'on'})`]);

      expect(result.status).toBe(1);
      expect(printed.status).toBe(1);
      expect(printed.stdout).toBe(result.stdout);
      expect(result.stdout).toBe((mode === 'off') ? '' : '[\n  1,\n  ');
    }

    // With no `incrementalWrites`, a printed value is made whole.
    expect(run([...args, '--incremental-writes=on',
      'import { fval1 } from core:dataFormats; fval1.write(stdout, [1, stdout])']).stdout).toBe('');

    // And it is the same to `stderr`, which is not where the results go.
    for (const incremental of [false, true]) {
      const printed = run([...args,
        'import { fval1 } from core:dataFormats; '
        + 'fval1.write(stderr, [1, stdout], '
        + `incrementalWrites: ${incremental})`]);

      expect(printed.stderr.startsWith('[\n  1,\n  ')).toBe(incremental);
    }
  });
});

describe('--write-format', () => {
  test('writes the JSONC prefix before each value', () => {
    const result = run(
      ['--write-format=jsonc:prefixed', '--read-from=in.fval', 'it; it'],
      { 'in.fval': '[1.0, 2.0] {}' });

    expect(result).toStrictEqual({
      status: 0,
      stdout: '// -*- jsonc -*-\n[\n  1,\n  2\n]\n// -*- jsonc -*-\n[\n  1,\n  2\n]\n'
        + '// -*- jsonc -*-\n{}\n// -*- jsonc -*-\n{}\n',
      stderr: ''
    });
  });

  test('writes no JSONC prefix when there is no value', () => {
    const result = run(
      ['--write-format=jsonc:prefixed', '--read-from=in.fval'],
      { 'in.fval': '  ' });

    expect(result).toStrictEqual({ status: 0, stdout: '', stderr: '' });
  });

  test('writes compact JSON with `json:compact` and `jsonc:compact,prefixed`', () => {
    const files = { 'in.fval': '{ a: [1.0, "x"] }' };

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
    ${'--write-format=fvj1:compact'} | ${'`fvj1` takes no `--write-format` variants.'}
    ${'--write-format=json:prefixed'} | ${'`json` does not take the `prefixed` variant (`jsonc` does).'}
    ${'--write-format=debug:prefixed'} | ${'`debug` does not take the `prefixed` variant.'}
    ${'--read-format=fval'}          | ${'Unknown read format: `fval`.'}
    ${'--read-format=fval1:compact'} | ${'Unknown read-format variant: `compact`.'}
    ${'--read-format'}               | ${'`--read-format` needs a format.'}
  `('exits with status 2 for `$option`, a usage error', ({ option, message }) => {
    const result = run([option, '--read-from=in.fval'], { 'in.fval': '1' });

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(`fvi: ${message}\nTry \`fvi --help\`.\n`);
  });
});

describe('`args`, `argv`, and `env`', () => {
  const CLASSES = '[args.class.name, argv.class.name, env.class.name]';

  test('are granted in every mode', () => {
    const files = { 'in.fval': '1 2' };

    expect(run(['--read-from=in.fval', '--write-format=compact', CLASSES], files).stdout)
      .toBe('[@Array,@Array,@Record]\n[@Array,@Array,@Record]\n');
    expect(run(['--read-from=in.fval', '--read-format=fval1:whole-file', '--write-format=compact', CLASSES],
      { 'in.fval': '1' }).stdout).toBe('[@Array,@Array,@Record]\n');
    expect(run(['--read-value=1', '--write-format=compact', CLASSES]).stdout)
      .toBe('[@Array,@Array,@Record]\n');
    expect(run(['--no-read', '--write-format=compact', 'args', 'x']).stdout)
      .toBe('["x"]\n');
  });

  test('are what replaces `globals`', () => {
    const result = run(['--no-read', 'globals']);

    expect(result.status).toBe(2);
    expect(result.stderr).toBe('(program):1:1-7: Unbound variable: `globals`;'
      + ' use `args`, `argv`, or `env`, as the vat grants them.\n');
  });

  test('has `argv` as the host gave it, the program first', () => {
    const args   = ['--no-read', '--write-format=compact', 'argv', 'x'];
    const result = run(args);

    expect(result).toStrictEqual(
      { status: 0, stdout: '["fvi","--no-read","--write-format=compact","argv","x"]\n', stderr: '' });
  });

  test('has `env` as a record of the environment variables', () => {
    const result = run(
      ['--no-read', '--write-format=compact', 'env; env["B"]'], {},
      { B: 'bee', A: 'ay' });

    expect(result.stdout).toBe('{A:"ay",B:"bee"}\n"bee"\n');
    expect(run(['--no-read', 'env.class.name']).stdout).toBe('@Record\n');
  });

  test('has `args`: the arguments after the expression, options included', () => {
    expect(run(['--no-read', '--write-format=compact', 'args']).stdout).toBe('[]\n');
    expect(run(['--no-read', '--write-format=compact', 'args', 'a', '--b', '-', '1'])
      .stdout).toBe('["a","--b","-","1"]\n');
    expect(run(['--no-read', '--write-format=compact', '--', 'args', '--no-read'])
      .stdout).toBe('["--no-read"]\n');
    expect(run(['--write-format=compact', '--read-value=1', 'args; it', 'a']).stdout)
      .toBe('["a"]\n1\n');
  });

  test('has no `args` without an expression argument', () => {
    expect(run(['--read-value=[1]', '--write-format=compact']).stdout).toBe('[1]\n');
  });

  test('translates the arguments per `--arg-format`', () => {
    const compact = (...args) =>
      run(['--no-read', '--write-format=compact', ...args, 'args', '1', '[2]', 'fval1: "x"']);

    expect(compact().stdout).toBe('["1","[2]","fval1: \\"x\\""]\n');
    expect(compact('--arg-format=string').stdout).toBe('["1","[2]","fval1: \\"x\\""]\n');
    expect(compact('--arg-format=fval1').stdout).toBe('[1,[2],"x"]\n');
    expect(run(['--no-read', '--write-format=compact', '--arg-format=json', 'args', '1', '[2]', '"x"'])
      .stdout).toBe('[1.0,[2.0],"x"]\n');
    expect(run(['--no-read', '--write-format=compact', '--arg-format=jsonc', 'args', '1 // c'])
      .stdout).toBe('[1.0]\n');
    expect(run(['--no-read', '--write-format=compact', '--arg-format=fvj1', 'args', 'fvj1:{"/BigInt@1":"AQ"}'])
      .stdout).toBe('[1]\n');
  });

  test('is a usage error for an argument that does not parse, naming its position', () => {
    for (const [args, message] of [
      [['--arg-format=fval1', 'args', '1', 'x'], '(argument #2):1:1: Unexpected word: `x`.'],
      [['--arg-format=fval1', 'args', '1 2'], '(argument #1):1:3: Unexpected token `2` after the value.'],
      [['--arg-format=json', 'args', '[1,]'], '(argument #1):1:4: Unexpected token `]`; expected a value.'],
      [['--arg-format=json', 'args', '1 // c'], '(argument #1):1:3: Unexpected character: `/`.']
    ]) {
      const result = run(['--no-read', ...args]);
      expect(result.status).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe(`${message}\n`);
    }
  });

  test.each([
    ['nested parentheses', `${'('.repeat(20000)}1${')'.repeat(20000)}`],
    ['a flat sum, whose AST is deep', `1${' + 1'.repeat(20000)}`]
  ])('reports a failure of the engine in parsing an argument, naming it, with status 2: %s', (label_unused, arg) => {
    expect(run(['--no-read', '--arg-format=flan-code', 'args', '1', arg]))
      .toStrictEqual({
        status: 2,
        stdout: '',
        stderr: '(argument #2): The engine failed: the stack overflowed.\n'
      });
  });

  test('is a usage error for a malformed `--arg-format`', () => {
    for (const [arg, message] of [
      ['--arg-format', '`--arg-format` needs a format.'],
      ['--arg-format=', '`--arg-format` needs a format.'],
      ['--arg-format=bogus', 'Unknown arg format: `bogus`.'],
      ['--arg-format=fval1:compact', '`--arg-format` takes no variants: `fval1:compact`.'],
      ['--arg-format=string:multi', '`--arg-format` takes no variants: `string:multi`.']
    ]) {
      const result = run(['--no-read', arg, 'args', '1']);
      expect(result.status).toBe(2);
      expect(result.stderr).toBe(`fvi: ${message}\nTry \`fvi --help\`.\n`);
    }
  });

  test('accepts `--arg-format` with no arguments', () => {
    expect(run(['--no-read', '--arg-format=json', '--write-format=compact', 'args']))
      .toStrictEqual({ status: 0, stdout: '[]\n', stderr: '' });
  });

  test('writes an object in `debug`, and exits with status 1 for FVAL1, FVJ1, and JSON, which have no form for one', () => {
    const json    = 'import { json } from core:dataFormats; json';
    const written = run(['--no-read', '--write-format=debug:compact', json]);

    expect(written).toStrictEqual({
      status: 0,
      stdout: '#ValueFormat(json)\n',
      stderr: ''
    });

    for (const [format, message] of [
      ['fval1', 'Cannot write a value of class `ValueFormat` as FVAL1.'],
      ['fvj1', 'Cannot write a value of class `ValueFormat` as FVJ1.'],
      ['json', 'Cannot write a value of class `ValueFormat` as JSON.'],
      ['jsonc', 'Cannot write a value of class `ValueFormat` as JSON.']
    ]) {
      const result = run(['--no-read', `--write-format=${format}`,
        'import { json } from core:dataFormats; 1.0; json']);
      expect(result.status).toBe(1);
      expect(result.stdout).not.toBe('');
      expect(result.stderr).toBe(`${message}\n`);
    }
  });

  test('writes the same text in color in `debug` as without', () => {
    const json   = 'import { json } from core:dataFormats; json';
    const plain  = run(['--no-read', '--write-format=debug',
      '--tty={ color: @none   }', json]);
    const styled = run(['--no-read', '--write-format=debug',
      '--tty={ color: @ansi16 }', json]);

    expect(plain.status).toBe(0);
    expect(styled.status).toBe(0);
    expect(styled.stdout).not.toBe(plain.stdout);
    expect(styled.stdout.replaceAll('\x1b', '').replace(/\[[0-9;]*m/g, ''))
      .toBe(plain.stdout);
  });

  test('requires `io.argv`', () => {
    expect(() => Fvi.run(['--no-read', '1'], { version: 'test', write: () => null }))
      .toThrow('io.argv');
  });
});

describe('an input whose read fails', () => {
  const eio = hostError('EIO');

  test('reports a failed read of the input at its source, by its code', () => {
    expect(run(['--write-format=compact', 'it'], { '-': { text: '1 2', error: eio } }))
      .toStrictEqual({ status: 1, stdout: '1\n', stderr: '(stdin): Cannot read: EIO.\n' });
    expect(run(['--read-from=in.fval', 'it'], { 'in.fval': { text: '', error: eio } }))
      .toStrictEqual(
        { status: 1, stdout: '', stderr: 'in.fval: Cannot read: EIO.\n' });
    expect(run(['--read-format=string:whole-file', '--read-from=in.txt', 'it'],
      { 'in.txt': { text: 'abc', error: eio } }))
      .toStrictEqual(
        { status: 1, stdout: '', stderr: 'in.txt: Cannot read: EIO.\n' });
  });

  test('reports a failed read of an option file as a usage error of the option', () => {
    const usage = (message) => ({
      status: 2, stdout: '', stderr: `fvi: ${message}\nTry \`fvi --help\`.\n`
    });

    expect(run(['--no-read', '--load-from=prog.flan'],
      { 'prog.flan': { text: '1', error: eio } }))
      .toStrictEqual(usage('--load-from: prog.flan: Cannot read: EIO.'));
    expect(run(['--no-read', '--tty=@tty.fval', '1'],
      { 'tty.fval': { text: '{', error: eio } }))
      .toStrictEqual(usage('--tty: tty.fval: Cannot read: EIO.'));
  });
});

describe('--load-from', () => {
  const usage = (message) => ({
    status: 2, stdout: '', stderr: `fvi: ${message}\nTry \`fvi --help\`.\n`
  });
  const located = (message) => ({
    status: 2, stdout: '', stderr: `${message}\n`
  });

  test('loads the program from a file, every non-option argument an arg', () => {
    const files = {
      'prog.flan': 'it.class.name\nargs\n',
      'in.fval':  '[1]'
    };

    expect(run(['--load-from=prog.flan', '--read-from=in.fval',
      '--write-format=compact', 'a', '--b'], files))
      .toStrictEqual(
        { status: 0, stdout: '@Array\n["a","--b"]\n', stderr: '' });
    expect(run(['--load-from=prog.flan', '--read-from=in.fval',
      '--write-format=compact', '--', '--a'], files))
      .toStrictEqual(
        { status: 0, stdout: '@Array\n["--a"]\n', stderr: '' });
  });

  test('takes options after it, up to the first non-option', () => {
    const files = { 'prog.flan': 'args' };

    expect(run(['--no-read', '--load-from=prog.flan', '--write-format=compact',
      'x', '--write-format=json'], files))
      .toStrictEqual(
        { status: 0, stdout: '["x","--write-format=json"]\n', stderr: '' });
  });

  test('satisfies `--no-read`, and combines with `--read-value` and `--arg-format`', () => {
    const prog = { 'prog.flan': 'it; args' };

    expect(run(['--no-read', '--load-from=lit.flan',
      '--write-format=debug:compact'], { 'lit.flan': '#"Odd Tag"(1)' }))
      .toStrictEqual({ status: 0, stdout: '#"Odd Tag"(1)\n', stderr: '' });
    expect(run(['--read-value=1', '--arg-format=fval1', '--load-from=prog.flan',
      '--write-format=compact', '[2]'], prog))
      .toStrictEqual({ status: 0, stdout: '1\n[[2]]\n', stderr: '' });
    expect(run(['--no-read', '--load-from=prog.flan'], prog))
      .toStrictEqual(located('prog.flan:1:1-2: Unbound variable: `it` '
        + '(there is no input with `--no-read`).'));
  });

  test('reports a program that does not parse at its place in the file', () => {
    expect(run(['--no-read', '--load-from=bad.flan'], { 'bad.flan': '1;\n[' }))
      .toStrictEqual(
        located('bad.flan:2:2: Expected a value.'));
  });

  test('is a usage error without a readable file, or with stdin', () => {
    expect(run(['--no-read', '--load-from=missing.flan']))
      .toStrictEqual(usage('--load-from: missing.flan: Cannot open file: ENOENT.'));
    expect(run(['--no-read', '--load-from=-']))
      .toStrictEqual(usage('Cannot read `--load-from` from stdin.'));
    expect(run(['--no-read', '--load-from']))
      .toStrictEqual(usage('`--load-from` needs a path.'));
    expect(run(['--load-from=a.flan', '--load-from=b.flan'],
      { 'a.flan': 'it', 'b.flan': 'it' }))
      .toStrictEqual(usage('Cannot repeat `--load-from`.'));
  });
});

describe('text longer than a string can be', () => {
  // We lower the limit, as no test can make strings of the real length; to
  // no less than the longest argument, which `core:options` makes strings of
  // as it parses the command line, nor the longest message, which system
  // Flan (`fviErrors`) makes as a string.
  const LIMIT         = 200;
  const withMaxLength = (fn) => StringUtil._testing_withMaxLength(LIMIT, fn);
  const TEXT_TOO_LONG = `Text too long: more than ${LIMIT} UTF-16 code units.`;

  test('exits with status 1 for a whole input read as one string', () => {
    withMaxLength(() => {
      const args = [
        '--read-format=string:whole-file', '--read-from=in.txt', 'it.length'
      ];

      expect(run(args, { 'in.txt': 'a'.repeat(LIMIT) }).stdout)
        .toBe(`${LIMIT}\n`);
      expect(run(args, { 'in.txt': 'a'.repeat(LIMIT + 1) })).toStrictEqual({
        status: 1, stdout: '', stderr: `in.txt: ${TEXT_TOO_LONG}\n`
      });
    });
  });

  test('exits with status 1 for a line, after the lines before it', () => {
    withMaxLength(() => {
      const args = ['--read-format=string', '--read-from=in.txt'];

      expect(run(args, { 'in.txt': `abc\n${'a'.repeat(LIMIT + 1)}\nxyz` }))
        .toStrictEqual({
          status: 1, stdout: '"abc"\n',
          stderr: `in.txt: ${TEXT_TOO_LONG}\n`
        });
    });
  });

  test('exits with status 2 for a program', () => {
    withMaxLength(() => {
      expect(run(['--no-read', '--load-from=p.flan'],
        { 'p.flan': '1 ; '.repeat(LIMIT / 4) + '1' }))
        .toStrictEqual({
          status: 2, stdout: '',
          stderr: `fvi: --load-from: p.flan: ${TEXT_TOO_LONG}\n`
        });
    });
  });

  test('exits with status 1 for a token, as a syntax error at its start', () => {
    withMaxLength(() => {
      expect(run(['--read-from=in.fval'],
        { 'in.fval': `1 "${'a'.repeat(LIMIT - 1)}"` }))
        .toStrictEqual({
          status: 1, stdout: '1\n',
          stderr: `in.fval:1:3: Token too long: more than ${LIMIT} UTF-16`
            + ' code units.\n'
        });
    });
  });

  test('cannot be written, and no part of the value is', () => {
    withMaxLength(() => {
      const args = ['--read-format=string', '--read-from=in.txt'];
      const tooLong = 'Cannot write the value: its text would be more than'
        + ` ${LIMIT} UTF-16 code units.`;

      // The second line is short enough to read, and its escape makes it
      // too long to write.
      for (const format of ['fval1', 'json', 'fvj1', 'debug']) {
        expect(run([...args, `--write-format=${format}`],
          { 'in.txt': `abc\n\t${'a'.repeat(LIMIT - 3)}\nxyz` })).toStrictEqual({
          status: 1,
          stdout: `${(format === 'fvj1') ? 'fvj1:' : ''}"abc"\n`,
          stderr: `in.txt: ${tooLong}\n`
        });
      }
    });
  });

  test('can be written when it is as long as a string can be', () => {
    withMaxLength(() => {
      expect(run(['--read-format=string', '--read-from=in.txt'],
        { 'in.txt': 'a'.repeat(LIMIT - 2) }))
        .toStrictEqual({
          status: 0, stdout: `"${'a'.repeat(LIMIT - 2)}"\n`, stderr: ''
        });
    });
  });
});

describe('a value nested too deep to write', () => {
  const deep = `${'['.repeat(512)}${']'.repeat(512)}`;

  test('exits with status 1 as the format writes it, after the values before it', () => {
    const tooDeep = 'Cannot write the value: nesting too deep: more than 512 levels.';

    // `[(it)]` nests the value read one level deeper: past the limit for
    // the second value.
    for (const format of ['fval1:compact', 'json:compact', 'fvj1']) {
      const prefix = (format === 'fvj1') ? 'fvj1:' : '';

      expect(run([`--write-format=${format}`, '--read-from=in.fval', '[(it)]'],
        { 'in.fval': `1.5\n${deep}\n2.5` })).toStrictEqual({
        status: 1,
        stdout: `${prefix}[1.5]\n`,
        stderr: `in.fval: ${tooDeep}\n`
      });
    }
  });

  test('is written in the `debug` form, cut short, or in full with the variant `full`', () => {
    const cut = `${'['.repeat(51)}...size 1${']'.repeat(51)}`;

    for (const [variants, text] of [['compact', cut], ['compact,full', `[${deep}]`]]) {
      const result = run(
        [`--write-format=debug:${variants}`, '--read-from=in.fval', '[(it)]'],
        { 'in.fval': `1.5\n${deep}\n2.5` });

      expect(result.status).toBe(0);
      expect(result.stdout).toBe(`[1.5]\n${text}\n[2.5]\n`);
    }
  });
});

describe('--incremental-writes', () => {
  // No color and no layout, with the output still detected (which
  // `--tty=none` turns off).
  const PLAIN   = '--tty={ color: @none, width: @none }';
  const deep    = `${'['.repeat(512)}${']'.repeat(512)}`;
  const tooDeep = 'Cannot write the value: nesting too deep: more than 512 levels.';

  /**
   * Runs with stdout a terminal or not, logging each write in the order made.
   *
   * @param {Array<string>} args The arguments.
   * @param {object} [files] The openable files, name to text.
   * @param {boolean} [isTTY] Whether stdout is a terminal.
   * @returns {{ status: number, events: Array<string> }} The status, and the
   *   log: `<fd>: <text>` for each write.
   */
  function runLogged(args, files = {}, isTTY = false) {
    const events = [];
    const status = Fvi.run(args, {
      argv:            ['fvi', ...args],
      isTTY,
      columns:         isTTY ? 80 : null,
      env:             {},
      write:           (fd, text) => events.push(`${fd}: ${text}`),
      openOutput:      openNoOutput,
      kindOf:          () => null,
      openSource:      (path) => {
        if (!Object.hasOwn(files, path)) {
          throw openError('ENOENT');
        }
        return inputOver(new TextEncoder().encode(files[path]));
      }
    });

    return { status, events };
  }

  /**
   * Joins the writes of a logged run to one output.
   *
   * @param {Array<string>} events The log.
   * @param {number} fd `1` or `2`.
   * @returns {string} What was written to it.
   */
  const joined = (events, fd) => events
    .filter((e) => e.startsWith(`${fd}: `))
    .map((e) => e.slice(3))
    .join('');

  test('is a usage error for an unknown mode, or none', () => {
    expect(run(['--incremental-writes=bogus'])).toStrictEqual({
      status: 2, stdout: '',
      stderr: 'fvi: `--incremental-writes` takes `on`, `off`, or `auto`.\n'
        + 'Try `fvi --help`.\n'
    });
    expect(run(['--incremental-writes'])).toStrictEqual({
      status: 2, stdout: '',
      stderr: 'fvi: `--incremental-writes` needs a mode.\nTry `fvi --help`.\n'
    });
  });

  test.each`
    format
    ${'fval1'}
    ${'fval1:compact'}
    ${'fval1:prefixed'}
    ${'fvj1'}
    ${'json'}
    ${'json:compact'}
    ${'jsonc:prefixed'}
    ${'debug'}
    ${'debug:compact'}
  `('writes the same text either way, for values that succeed, in `$format`', ({ format }) => {
    const input = (format.startsWith('json'))
      ? '[1.5, { a: "x\\ny", b: [true, null] }] {} "z"'
      : '[1, { a: "x\\ny", b: [@s, #0x[0102]] }] #Thing@1 { z: 2 } "z"';

    for (const color of [[], ['--tty={ color: @rgb, width: 50 }'],
      ['--tty={ color: @none, width: 50 }']]) {
      const args = [`--write-format=${format}`, ...color, '--read-from=in'];
      const off   = run(['--incremental-writes=off', ...args], { in: input });
      const on  = run(['--incremental-writes=on', ...args], { in: input });

      expect(off.status).toBe(0);
      expect(on).toStrictEqual(off);
    }
  });

  test('with `on`, writes the text of a value that fails before the error, ending its line first on a terminal', () => {
    const args  = ['--incremental-writes=on', PLAIN,
      '--write-format=compact', '--read-from=in', '[(it)]'];
    const files = { in: `1.5\n${deep}\n2.5` };
    const pipe  = runLogged(args, files, false);
    const tty   = runLogged(args, files, true);

    expect(pipe.status).toBe(1);
    expect(joined(pipe.events, 1)).toBe(`[1.5]\n${'['.repeat(512)}`);
    expect(tty.status).toBe(1);
    expect(joined(tty.events, 1)).toBe(`[1.5]\n${'['.repeat(512)}\n`);

    // Everything for stdout is written before the error.
    for (const { events } of [pipe, tty]) {
      expect(events.at(-1)).toBe(`2: in: ${tooDeep}\n`);
      expect(events.slice(0, -1).every((e) => e.startsWith('1: '))).toBe(true);
    }
  });

  test('with `off`, writes none of a value that fails', () => {
    expect(run(['--incremental-writes=off', '--write-format=compact', '--read-from=in', '[(it)]'],
      { in: `1.5\n${deep}\n2.5` })).toStrictEqual({
      status: 1, stdout: '[1.5]\n', stderr: `in: ${tooDeep}\n`
    });
  });

  test('with `on`, writes no newline after partial text that ends a line, or after none', () => {
    // Nothing of an `int` is written as JSON.
    expect(run(['--incremental-writes=on', '--write-format=json', '--read-from=in'],
      { in: '1.5 2' })).toStrictEqual({
      status: 1, stdout: '1.5\n',
      stderr: 'in: Cannot write a value of class `Int` as JSON.\n'
    });

    // Colored output goes out a line at a time, each line with its end.
    expect(run(['--incremental-writes=on', '--tty={ color: @ansi16 }', '--write-format=json', '--read-from=in'],
      { in: '[1.5, 2]' })).toStrictEqual({
      status: 1, stdout: '[\n  \x1b[34m1.5\x1b[0m,\n',
      stderr: 'in: Cannot write a value of class `Int` as JSON.\n'
    });
  });

  test('with `on`, writes the text that is there before an error partway through a JSON value', () => {
    expect(run(['--incremental-writes=on', '--write-format=json:compact', '--read-from=in'],
      { in: '[1.5, 2]' })).toStrictEqual({
      status: 1, stdout: '[1.5,',
      stderr: 'in: Cannot write a value of class `Int` as JSON.\n'
    });
  });

  test('with `on`, writes the JSONC prefix before a value\'s first text', () => {
    expect(run(['--incremental-writes=on', '--write-format=jsonc:prefixed', '--read-from=in'],
      { in: '[1.5, 2]' }).stdout).toBe('// -*- jsonc -*-\n[\n  1.5,\n  ');
    expect(run(['--incremental-writes=on', '--write-format=jsonc:prefixed', '--read-from=in'],
      { in: '2' }).stdout).toBe('// -*- jsonc -*-\n');
  });

  test('is `on` by default when stdout, the output, is a terminal, and `off` otherwise', () => {
    const args  = [PLAIN, '--write-format=compact', '--read-from=in', '[(it)]'];
    const files = { in: deep };

    expect(joined(runLogged(args, files, true).events, 1))
      .toBe(`${'['.repeat(512)}\n`);
    expect(joined(runLogged(args, files, false).events, 1)).toBe('');
    expect(joined(runLogged(['--incremental-writes=auto', ...args], files, true).events, 1))
      .toBe(`${'['.repeat(512)}\n`);
    expect(joined(runLogged(['--incremental-writes=off', ...args], files, true).events, 1))
      .toBe('');
    expect(joined(runLogged(['--incremental-writes=on', ...args], files, false).events, 1))
      .toBe('['.repeat(512));
  });

  test('with `--tty=none`, treats a terminal as not one: `auto` is `off`, and no line is ended before an error', () => {
    const args  = ['--tty=none', '--write-format=compact', '--read-from=in', '[(it)]'];
    const files = { in: deep };

    for (const isTTY of [false, true]) {
      expect(joined(runLogged(args, files, isTTY).events, 1)).toBe('');
      expect(joined(runLogged(['--incremental-writes=auto', ...args], files, isTTY).events, 1))
        .toBe('');
      expect(joined(runLogged(['--incremental-writes=on', ...args], files, isTTY).events, 1))
        .toBe('['.repeat(512));
    }
  });

  test('writes a series a value at a time either way, in the same writes', () => {
    const args  = ['--write-format=compact', '--read-from=in'];
    const files = { in: '[1] [2]\n3' };
    const off    = runLogged(['--incremental-writes=off', ...args], files);

    // The number at the end of the input is known to end only once the read
    // past it finds no more, before which the values so far are written.
    expect(off.events).toStrictEqual(['1: [1]\n[2]\n', '1: 3\n']);
    expect(runLogged(['--incremental-writes=on', ...args], files)).toStrictEqual(off);
  });

  test('with `on`, writes a value whose text is longer than a string can be, without making that text', () => {
    // As low as the longest argument or message (see "text longer than a
    // string can be").
    const limit = 200;

    StringUtil._testing_withMaxLength(limit, () => {
      const args  = ['--write-format=compact', '--read-from=in'];
      const item  = 'a'.repeat(90);
      const files = { in: `["${item}", "${item}", "${item}"]` };
      const on   = runLogged(['--incremental-writes=on', ...args], files);

      expect(on.status).toBe(0);
      expect(joined(on.events, 1)).toBe(`["${item}","${item}","${item}"]\n`);
      expect(on.events.every((e) => e.length <= ('1: '.length + limit)))
        .toBe(true);

      expect(run(['--incremental-writes=off', ...args], files)).toStrictEqual({
        status: 1, stdout: '',
        stderr: 'in: Cannot write the value: its text would be more than'
          + ` ${limit} UTF-16 code units.\n`
      });
    });
  });
});

describe('--write-to and --append-to', () => {
  const deep    = `${'['.repeat(512)}${']'.repeat(512)}`;
  const tooDeep = 'Cannot write the value: nesting too deep: more than 512 levels.';

  /**
   * Runs with output files, logging the I/O in the order done: `<fd>: <text>`
   * for each write to stdout or stderr, `open <path> <mode>` and `<path>:
   * <text>` and `close <path>` for an output file, `read` for each read of an
   * input, and `query` for each background query.
   *
   * @param {Array<string>} args The arguments.
   * @param {object} [options] Options: `files`, the files that may be read,
   *   name to text; `outputs`, the files that may be written, name to their
   *   contents at the start (`''` for an absent file); `ttys`, the names of
   *   the outputs that are terminals; `isTTY` and `stderrIsTTY`, whether
   *   stdout and stderr are terminals.
   * @returns {{ status: number, events: Array<string>, contents: object }}
   *   The status, the log, and each output's contents at the end.
   */
  function runWith(args, options = {}) {
    const {
      files = {}, outputs = {}, ttys = [], isTTY = false, stderrIsTTY = false
    } = options;
    const events   = [];
    const contents = { ...outputs };
    const status   = Fvi.run(args, {
      argv:            ['fvi', ...args],
      isTTY,
      columns:         isTTY ? 80 : null,
      stderrIsTTY,
      stderrColumns:   stderrIsTTY ? 80 : null,
      env:             {},
      terminal:        terminalOf(() => {
        events.push('query');
        return null;
      }),
      write:      (fd, text) => events.push(`${fd}: ${text}`),
      openSource: (path) => {
        if (!Object.hasOwn(files, path)) {
          throw openError('ENOENT');
        }
        const input = inputOver(new TextEncoder().encode(files[path]));

        return {
          read: (buffer) => {
            events.push('read');
            return input.read(buffer);
          },
          close: () => null
        };
      },
      kindOf:     () => null,
      openOutput: (path, append) => {
        if (!Object.hasOwn(outputs, path)) {
          throw openError('ENOENT');
        }

        events.push(`open ${path} ${append ? 'append' : 'write'}`);

        if (!append) {
          contents[path] = '';
        }

        return {
          write: (text) => {
            events.push(`${path}: ${text}`);
            contents[path] += text;
          },
          close:   () => events.push(`close ${path}`),
          isTTY:   ttys.includes(path),
          columns: ttys.includes(path) ? 60 : null
        };
      }
    });

    return { status, events, contents };
  }

  test('writes the results to the file, opened before any input is read, and closes it', () => {
    const result = runWith(['--write-format=compact', '--read-from=in', '--write-to=out'],
      { files: { in: '[1] 2' }, outputs: { out: 'old text\n' } });

    expect(result.status).toBe(0);
    expect(result.contents.out).toBe('[1]\n2\n');
    expect(result.events[0]).toBe('open out write');
    expect(result.events.at(-1)).toBe('close out');
    expect(result.events.some((e) => e.startsWith('1: '))).toBe(false);
  });

  test('appends the results to the file with `--append-to`, keeping what it holds', () => {
    const result = runWith(['--write-format=compact', '--read-value=[1]', '--append-to=out'],
      { outputs: { out: 'old text' } });

    expect(result.status).toBe(0);
    expect(result.contents.out).toBe('old text[1]\n');
    expect(result.events[0]).toBe('open out append');
  });

  test('writes to stdout for `-`, as by default, with either option', () => {
    for (const option of [[], ['--write-to=-'], ['--append-to=-']]) {
      expect(runWith([...option, '--read-value=1']).events)
        .toStrictEqual(['1: 1\n']);
    }
  });

  test('is a usage error for a file that cannot be opened, before any input is read', () => {
    for (const option of ['write-to', 'append-to']) {
      expect(runWith([`--${option}=nowhere/out`, '--read-from=in'],
        { files: { in: '1' } }).events).toStrictEqual([
        `2: fvi: --${option}: nowhere/out: Cannot open file: ENOENT.\nTry \`fvi --help\`.\n`
      ]);
      expect(runWith([`--${option}=nowhere/out`]).status).toBe(2);
    }
  });

  test('is a usage error for a missing path, a repeated option, or both options', () => {
    const usage = (message) => [`2: fvi: ${message}\nTry \`fvi --help\`.\n`];

    expect(runWith(['--write-to']).events).toStrictEqual(usage('`--write-to` needs a path.'));
    expect(runWith(['--append-to']).events).toStrictEqual(usage('`--append-to` needs a path.'));
    expect(runWith(['--write-to=a', '--write-to=a']).events)
      .toStrictEqual(usage('Cannot repeat `--write-to`.'));
    expect(runWith(['--append-to=a', '--append-to=b']).events)
      .toStrictEqual(usage('Cannot repeat `--append-to`.'));
    expect(runWith(['--append-to=a', '--write-to=b']).events)
      .toStrictEqual(usage('Cannot combine `--write-to` with `--append-to`.'));
  });

  test('writes `--help` and `--version` to stdout, opening no file', () => {
    const { events } =
      runWith(['--write-to=out', '--version'], { outputs: { out: '' } });

    expect(events).toHaveLength(1);
    expect(events[0]).toMatch(/^1: fvi [0-9]+\.[0-9]+\.[0-9]+\n$/);
  });

  test('opens no file for a syntax error or an unbound variable in the program', () => {
    for (const program of ['(', 'nope']) {
      const result = runWith(['--write-to=out', '--read-value=1', program],
        { outputs: { out: 'old text\n' } });

      expect(result.status).toBe(2);
      expect(result.contents.out).toBe('old text\n');
      expect(result.events.some((e) => e.startsWith('open'))).toBe(false);
    }
  });

  test('writes what is held to the file before an error on stderr', () => {
    const result = runWith(['--write-format=compact', '--read-from=in', '--write-to=out'],
      { files: { in: '[1] ]' }, outputs: { out: '' } });

    expect(result.status).toBe(1);
    expect(result.events.filter((e) => !e.startsWith('read'))).toStrictEqual([
      'open out write',
      'out: [1]\n',
      '2: in:1:5: Unmatched `]`.\n',
      'close out'
    ]);
  });

  test('decides `--incremental-writes=auto` by the output, not by stdout', () => {
    const args = ['--tty={ color: @none, width: @none }',
      '--write-format=compact', '--read-from=in', '[(it)]'];

    // Stdout a terminal, the output a file: whole.
    const toFile = runWith(['--write-to=out', ...args],
      { files: { in: deep }, outputs: { out: '' }, isTTY: true });

    expect(toFile.status).toBe(1);
    expect(toFile.contents.out).toBe('');

    // The output a terminal, stdout not: as it is made, and its line ended.
    const toTty = runWith(['--write-to=tty', ...args],
      { files: { in: deep }, outputs: { tty: '' }, ttys: ['tty'] });

    expect(toTty.status).toBe(1);
    expect(toTty.contents.tty).toBe(`${'['.repeat(512)}\n`);
    expect(toTty.events.at(-2)).toBe(`2: in: ${tooDeep}\n`);

    // With `on`, to a file: no newline after the partial text.
    const onToFile = runWith(['--incremental-writes=on', '--append-to=out', ...args],
      { files: { in: deep }, outputs: { out: 'x\n' } });

    expect(onToFile.contents.out).toBe(`x\n${'['.repeat(512)}`);
  });

  test('colors by the output, takes its width from it, and asks the terminal for the background', () => {
    const args   = ['--write-format=compact', '--read-value=[1]'];
    const toTty  = runWith([...args, '--write-to=tty'],
      { outputs: { tty: '' }, ttys: ['tty'] });
    const toFile = runWith([...args, '--write-to=out'],
      { outputs: { out: '' }, isTTY: true });

    expect(toTty.contents.tty).toBe('[\x1b[34m1\x1b[0m]\n');
    expect(toTty.events).toContain('query');
    expect(toFile.contents.out).toBe('[1]\n');
    expect(toFile.events).not.toContain('query');

    // The border's top line is as wide as the output's terminal.
    const framed = runWith([...args, '--write-to=tty',
      '--tty={ colorMode: @light, paletteOverrides: { border: {} } }'],
    { outputs: { tty: '' }, ttys: ['tty'] });

    expect(framed.contents.tty.split('\n')[0]).toBe(' '.repeat(60));
  });

  test('asks the terminal for the background once, for an output which is a terminal and for the program\'s streams', () => {
    const result = runWith(['--write-format=compact', '--read-value=[1]',
      '--write-to=tty',
      'import { debug } from core:dataFormats; debug.write(stderr, it); it'],
    { outputs: { tty: '' }, ttys: ['tty'], stderrIsTTY: true });

    expect(result.status).toBe(0);
    expect(result.contents.tty).toBe('[\x1b[34m1\x1b[0m]\n');
    expect(result.events).toContain('2: [\n  \x1b[34m1\x1b[0m\n]\n');
    expect(result.events.filter((e) => e === 'query')).toHaveLength(1);
  });
});

describe('the streams `stdout` and `stderr`', () => {
  test('are bound, with `--no-read` as without', () => {
    expect(run(['--no-read', '--write-format=compact', 'stdout.class.name']))
      .toStrictEqual({ status: 0, stdout: '@OutputStream\n', stderr: '' });
    expect(run(['--read-value=1', '--write-format=compact', 'stderr.class.name']))
      .toStrictEqual({ status: 0, stdout: '@OutputStream\n', stderr: '' });
  });

  test('print among the results, and write nothing for the calls', () => {
    const result = run(['--no-read', '--write-format=compact',
      'import { debug } from core:dataFormats; '
        + 'stdout.printStr("a\\n"); 1; stderr.printStr("e\\n"); debug.write(stdout, [2]); 3']);

    expect(result).toStrictEqual(
      { status: 0, stdout: 'a\n1\n[\n  2\n]\n3\n', stderr: 'e\n' });
  });

  test('writes nothing at all for a program which produces `void`', () => {
    for (const format of ['fval1', 'fvj1', 'json', 'jsonc:prefixed', 'debug']) {
      expect(run(['--no-read', `--write-format=${format}`,
        'stdout.printStr("")']))
        .toStrictEqual({ status: 0, stdout: '', stderr: '' });
    }
  });

  test('style what is printed by `--tty` where the program gives no style', () => {
    const args = ['--no-read', '--write-format=compact',
      '--tty={ color: @ansi16 }'];
    const result = run([...args,
      'import { debug } from core:dataFormats; '
        + 'debug.write(stdout, "x", layout: @compact); '
        + 'stdout.printStr("y\\n"); '
        + 'debug.write(stderr, "z", layout: @compact); "r"']);

    expect(result.status).toBe(0);
    // A string is styled; `printStr` is never.
    expect(result.stdout.startsWith('\x1b[')).toBe(true);
    expect(result.stdout).toContain('"x"');
    expect(result.stdout).toContain('\ny\n');
    expect(result.stderr.startsWith('\x1b[')).toBe(true);
    expect(result.stderr).toContain('"z"');
  });

  test('take the program\'s own `palette` and `width` over `--tty`\'s', () => {
    const args = ['--no-read', '--write-format=compact',
      '--tty={ color: @ansi16, width: 50 }'];
    const long = `[${Array(20).fill('1000').join(', ')}]`;
    const result = run([...args,
      'import { debug } from core:dataFormats; '
        + `debug.write(stdout, ${long}, layout: @compact, palette: {}); `
        + `debug.write(stderr, ${long}, layout: @compact, width: @none)`]);

    expect(result.status).toBe(0);
    // An empty palette styles nothing; the width is still `--tty`'s.
    expect(result.stdout).not.toContain('\x1b[');
    expect(result.stdout).toContain('\\\n');
    // `width: @none` lays nothing out; the palette is still `--tty`'s.
    expect(result.stderr).toContain('\x1b[');
    expect(result.stderr).not.toContain('\\\n');
  });

  test('detect each stream on its own', () => {
    const program = 'import { debug } from core:dataFormats; '
      + 'debug.write(stdout, 1, layout: @compact); '
      + 'debug.write(stderr, 2, layout: @compact)';
    const onlyStdout = run(['--no-read', program], {}, {},
      { isTTY: true, columns: 80, stderrIsTTY: false });
    const onlyStderr = run(['--no-read', program],
      {}, {}, { isTTY: false, stderrIsTTY: true, stderrColumns: 80 });

    expect(onlyStdout.stdout).toContain('\x1b[');
    expect(onlyStdout.stderr).toBe('2\n');
    expect(onlyStderr.stdout).toBe('1\n');
    expect(onlyStderr.stderr).toContain('\x1b[');
  });

  test('style neither stream with `--tty=none`, terminals or not', () => {
    const result = run(['--no-read', '--tty=none',
      'import { debug } from core:dataFormats; '
        + 'debug.write(stdout, 1, layout: @compact); '
        + 'debug.write(stderr, 2, layout: @compact)'], {}, {},
    { isTTY: true, columns: 80, stderrIsTTY: true, stderrColumns: 80 });

    expect(result).toStrictEqual({ status: 0, stdout: '1\n', stderr: '2\n' });
  });

  test('ask the terminal for its background color at most once', () => {
    let asked = 0;
    const terminal = {
      isTTY: true, columns: 80, stderrIsTTY: true, stderrColumns: 80,
      queryBackground: () => {
        asked++;
        return null;
      }
    };
    const result = run(['--no-read',
      'import { debug } from core:dataFormats; debug.write(stdout, 1); debug.write(stderr, 2); 3'], {}, {}, terminal);

    expect(result.status).toBe(0);
    expect(asked).toBe(1);
  });

  test('leave a stream unstyled until something is printed to it', () => {
    let asked = 0;
    const terminal = {
      isTTY: false, stderrIsTTY: true, stderrColumns: 80,
      queryBackground: () => {
        asked++;
        return null;
      }
    };

    expect(run(['--no-read', '1'], {}, {}, terminal).status).toBe(0);
    expect(asked).toBe(0);
  });

  test('leave the terminal unasked for a value printed with a palette, and fill in the width', () => {
    let asked = 0;
    const terminal = {
      isTTY: false, stderrIsTTY: true, stderrColumns: 60,
      queryBackground: () => {
        asked++;
        return null;
      }
    };
    const result = run(['--no-read',
      'import { debug } from core:dataFormats; '
        + `debug.write(stderr, "${'x'.repeat(100)}", palette: {})`],
    {}, {}, terminal);

    expect(result.status).toBe(0);
    expect(asked).toBe(0);
    expect(result.stderr).not.toContain('\x1b');
    expect(result.stderr.split('\n')[0]).toHaveLength(60);
  });

  test('leave out a `border` a stream has no width to draw', () => {
    const result = run(['--no-read',
      '--tty={ color: @ansi16, paletteOverrides: { border: { background: "white" } } }',
      'import { debug } from core:dataFormats; debug.write(stderr, 1, layout: @compact)'], {}, {},
    { isTTY: true, columns: 60, stderrIsTTY: false });

    expect(result.status).toBe(0);
    expect(result.stderr.endsWith('1\x1b[0m\n')).toBe(true);
    expect(result.stderr.split('\n')).toHaveLength(2);
  });
});

describe('`exit`', () => {
  test('`exit.break()` ends the run with its status, after the results before it', () => {
    expect(run(['--read-from=in.fval', 'it == 3 ? exit.break(5) : it'],
      { 'in.fval': '1 2 3 4' }))
      .toStrictEqual({ status: 5, stdout: '1\n2\n', stderr: '' });
    expect(run(['--no-read', 'exit.break()']))
      .toStrictEqual({ status: 0, stdout: '', stderr: '' });
    expect(run(['--no-read', '1; exit.break(2); 3']))
      .toStrictEqual({ status: 2, stdout: '1\n', stderr: '' });
  });

  test('a bad status is a value error, with status 1', () => {
    expect(run(['--no-read', 'exit.break(-2)'])).toStrictEqual({
      status: 1,
      stdout: '',
      stderr: '(program):1:1-14: Argument 1 of `.break()` must be from 0 to 255; got `-2`.\n'
    });
  });
});

describe('Fvi: the streams\' terminal facts', () => {
  const PROGRAM = 'stdout.printStr(`${stdout.isTerminal} ${stdout.columns ?? @none} '
    + '${stderr.isTerminal} ${stderr.columns ?? @none}`)';

  test.each`
    label               | terminal                                                                  | expected
    ${'none'}           | ${{ isTTY: false, columns: null }}                                        | ${'false @none false @none'}
    ${'both terminals'} | ${{ isTTY: true, columns: 80, stderrIsTTY: true, stderrColumns: 100 }}    | ${'true 80 true 100'}
  `('gives the I/O environment\'s facts: $label', ({ terminal, expected }) => {
    const { status, stdout, stderr } =
      run(['--no-read', PROGRAM], {}, {}, terminal);

    expect(stderr).toBe('');
    expect(status).toBe(0);
    expect(stdout).toBe(expected);
  });
});

describe('the command-line prelude', () => {
  test('imports the `core:` namespaces for a program given inline, beside the grant\'s names', () => {
    const result = run(['--no-read', '--write-format=compact',
      '[args, stdout.class.name, terminal.isPresent, env.class.name, argv.length]; '
        + '[base.Function.name, dataFormats.json.class.name, tty.modeOf("#ffffff"), '
        + 'intrinsics.class.name]',
      'x']);

    expect(result.stderr).toBe('');
    expect(result.stdout).toBe('[["x"],@OutputStream,false,@Record,5]\n'
      + '[@Function,@ValueFormat,@light,@Intrinsics]\n');
  });

  test('makes its names imports, which a program may not declare again', () => {
    const result = run(['--no-read', 'const base = 1; base']);

    expect(result.status).toBe(2);
    expect(result.stderr).toBe('(program):1:7: Cannot declare `base` twice.\n');
  });

  test('leaves a granted name the program\'s to declare', () => {
    expect(run(['--no-read', 'const stdout = 1; stdout']).stdout)
      .toBe('1\n');
  });

  test('may be hidden in a scope inside the program\'s', () => {
    expect(run(['--read-value=1', '--write-format=compact',
      '{ const stdout = it + 1; => [stdout, it] }']).stdout).toBe('[2,1]\n');
  });

  test('is not given to a program loaded with `--load-from`', () => {
    const result = run(['--no-read', '--load-from=prog.flan'],
      { 'prog.flan': 'base' });

    expect(result.status).toBe(2);
    expect(result.stderr).toBe('prog.flan:1:1-4: Unbound variable: `base`.\n');
  });

  test('leaves the grant to a program loaded with `--load-from`', () => {
    const result = run(['--no-read', '--write-format=compact',
      '--load-from=prog.flan', 'x'], { 'prog.flan': 'args' });

    expect(result.stdout).toBe('["x"]\n');
  });
});

describe('writes which fail', () => {
  /**
   * Runs, with each write to a stream given in `failing` failing with the
   * error code given there, and each to the output file `out` as `outFails`
   * says, logging each other write, each open of `out`, and the exit, if the
   * run exits. A process's exit does not return, so the exit is the end of
   * the log: it throws `Exit`, and nothing done after it is logged.
   *
   * @param {Array<string>} args The arguments.
   * @param {object} [options] Options: `failing`, the error code each write
   *   to a stream fails with, by the stream; `outFails`, the one each write
   *   to `out` fails with, if any; and `exits`, whether the host has an
   *   `exit()` (by default, it does).
   * @returns {{ status: number, events: Array<string> }} The status, which
   *   is the exit's if the run exited; and the log: `<fd>: <text>` for each
   *   write to a stream, `open out` and `out: <text>` for the output file,
   *   and `exit <status>` for the exit.
   */
  function runFailing(args, options = {}) {
    const { failing = {}, outFails = null, exits = true } = options;
    const events = [];
    let   exited = null;

    const logged = (/** @type {string} */ place, /** @type {*} */ data,
        /** @type {?string} */ code) => {
      if (exited !== null) {
        return;
      } else if (code !== null) {
        throw hostError(code);
      }

      events.push(`${place}: ${(typeof data === 'string')
        ? data
        : Utf8.decode(data)}`);
    };

    const write = (/** @type {number} */ fd, /** @type {*} */ data) =>
      logged(String(fd), data, failing[fd] ?? null);

    const status = Fvi.run(args, {
      argv:            ['fvi', ...args],
      isTTY:           false,
      columns:         null,
      env:             {},
      write,
      writeBytes:      write,
      ...(exits
        ? {
          exit: (/** @type {number} */ s) => {
            events.push(`exit ${s}`);
            exited = s;
            throw new Exit(s);
          }
        }
        : {}),
      openSource: () => {
        throw openError('ENOENT');
      },
      kindOf:     () => null,
      openOutput: (path) => {
        if (path !== 'out') {
          throw openError('EACCES');
        }

        events.push('open out');

        return {
          write: (/** @type {string} */ text) => logged('out', text, outFails),
          close: () => null
        };
      }
    });

    return { status: exited ?? status, events };
  }

  test('end the run at once, quietly, with status 141, at a write which finds the reader of stdout gone', () => {
    for (const args of [
      ['--read-value=1', 'it'],
      ['--no-read', 'stdout.printStr("x\\n"); exit.break(3)'],
      ['--no-read', 'stdout.printStr("x\\n"); [1][@x]']
    ]) {
      expect(runFailing(args, { failing: { 1: 'EPIPE' } }).status).toBe(141);
    }

    expect(runFailing(['--read-value=1', 'it'], { failing: { 1: 'EPIPE' } }))
      .toStrictEqual({ status: 141, events: ['exit 141'] });
  });

  test('still write what was written to stderr, whose writing out of the results found stdout\'s reader gone', () => {
    expect(runFailing(['--no-read', ''
      + 'stdout.printStr("x\\n"); stderr.printStr("after\\n"); '
      + 'stderr.printStr("more\\n")'], { failing: { 1: 'EPIPE' } }))
      .toStrictEqual({ status: 141, events: ['2: after\n', 'exit 141'] });
  });

  test('end the run at once, with status 141, at a write which finds the reader of stderr gone, the results written', () => {
    expect(runFailing(['--no-such-option'], { failing: { 2: 'EPIPE' } }))
      .toStrictEqual({ status: 141, events: ['exit 141'] });
    expect(runFailing([
      '--write-to=out', '--read-value=1', '--read-value=2',
      'it == 2 ? stderr.printStr("e\\n") : it'
    ], { failing: { 2: 'EPIPE' } }))
      .toStrictEqual({
        status: 141, events: ['open out', 'out: 1\n', 'exit 141']
      });
  });

  test('report a write which fails otherwise as a runtime error, with status 1', () => {
    expect(runFailing(['--read-value=1', 'it'], { failing: { 1: 'EBADF' } }))
      .toStrictEqual({
        status: 1, events: ['2: Cannot write to `stdout`: EBADF.\n']
      });
    expect(runFailing(['--no-read', 'stdout.writeBytes(#0x[41])'],
      { failing: { 1: 'EBADF' } }))
      .toStrictEqual({
        status: 1,
        events: ['2: (program):1:1-26: Cannot write to `stdout`: EBADF.\n']
      });
  });

  test('report the run\'s own error first, where the results can\'t be written before it', () => {
    const values  = ['--read-value=1', '--read-value="a"', 'it + 1'];
    const message =
      '(value #2): (program):1:1-6: Cannot call `."op +"()` on a value of'
      + ' class `String`.';

    expect(runFailing(values, { failing: { 1: 'ENOSPC' } }))
      .toStrictEqual({
        status: 1,
        events: [
          `2: ${message}\n`, '2: Cannot write to `stdout`: ENOSPC.\n'
        ]
      });
    expect(runFailing(['--write-to=out', ...values], { outFails: 'ENOSPC' }))
      .toStrictEqual({
        status: 1,
        events: [
          'open out', `2: ${message}\n`, '2: Cannot write to `out`: ENOSPC.\n'
        ]
      });
    expect(runFailing(values, { failing: { 1: 'ENOSPC', 2: 'EIO' } }))
      .toStrictEqual({ status: 1, events: [] });
  });

  test('report a write to the output file which fails as a runtime error naming it, with status 1', () => {
    expect(runFailing(['--write-to=out', '--read-value=1', 'it'],
      { outFails: 'EPIPE' }))
      .toStrictEqual({
        status: 1,
        events: ['open out', '2: Cannot write to `out`: EPIPE.\n']
      });
  });

  test('report a reader gone as any other failure where the host cannot exit', () => {
    expect(runFailing(['--read-value=1', 'it'],
      { failing: { 1: 'EPIPE' }, exits: false }))
      .toStrictEqual({
        status: 1, events: ['2: Cannot write to `stdout`: EPIPE.\n']
      });
  });
});
