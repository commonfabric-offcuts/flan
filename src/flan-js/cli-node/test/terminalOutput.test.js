/**
 * Runs the `fvi` CLI (`bin/fvi.js`), and for what they share, the `flan` CLI
 * (`bin/flan.js`), as a program with its output attached to a
 * pseudo-terminal, and with it attached to a pipe or a file, to check
 * everything which depends on whether the output is a terminal, with the real
 * descriptor rather than a stand-in: that `--incremental-writes=auto` writes a
 * value as it is made to a terminal and whole otherwise (a terminal which
 * `--tty=none` says to treat as not one included), that plain results are laid
 * out at a terminal's width and not with `--tty=none`, and that color follows
 * the output, whether the output is stdout or the file `--write-to` names
 * (`/dev/tty`, with stdout redirected; or a file, with stdout the terminal);
 * and that an error message starts on a line of its own at a terminal. The
 * pseudo-terminal comes from `script(1)`, which runs a command under one on
 * macOS and on Linux (the two take different arguments). Where there is no
 * `script`, the tests are skipped, and one test, named for the reason, stands
 * in for them. This package is Node-only, so these tests never run in a
 * browser.
 */

import * as childProcess from 'node:child_process';
import * as fs from 'node:fs';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';

/** @type {string} The path of the `fvi` CLI, in its package's `bin/`. */
const FVI = fileURLToPath(new URL('../../fvi/bin/fvi.js', import.meta.url));

/** @type {string} The path of the `flan` CLI, in its package's `bin/`. */
const FLAN =
  fileURLToPath(new URL('../../flan-cmd/bin/flan.js', import.meta.url));

/**
 * @type {string} A value nested as deep as FVAL1 writes; `[(it)]` makes it
 * one level too deep.
 */
const DEEP = `${'['.repeat(512)}${']'.repeat(512)}`;

/** @type {string} The error for a value one level too deep. */
const TOO_DEEP = '(value #1): Cannot write the value: nesting too deep: more than 512 levels.\n';

/**
 * Quotes a word for a POSIX shell.
 *
 * @param {string} word The word.
 * @returns {string} The word, single-quoted.
 */
function shellQuoted(word) {
  return `'${word.replaceAll('\'', '\'\\\'\'')}'`;
}

/**
 * Runs a command with stdout (and stderr, and stdin) a pseudo-terminal, by
 * way of `script(1)`, and gets what it wrote there, as the terminal shows it
 * to a reader: with the terminal's `\r\n` line ends made `\n`, and without the
 * `^D` the terminal echoes when `script` passes on the end of its own stdin.
 *
 * @param {Array<string>} command The command and its arguments.
 * @returns {{ status: ?number, output: ?string, error: ?string }} The status
 *   (`null` if a signal ended it) and the output, or the reason the command
 *   could not be run.
 */
function runOnTerminal(command) {
  const args = (process.platform === 'linux')
    ? ['-qec', command.map(shellQuoted).join(' '), '/dev/null']
    : ['-q', '/dev/null', ...command];
  const result = childProcess.spawnSync('script', args, {
    stdio:    ['ignore', 'pipe', 'pipe'],
    encoding: 'utf-8',
    env:      { PATH: process.env.PATH, TERM: 'xterm-256color' },
    timeout:  60_000
  });

  if (result.error) {
    return { status: -1, output: null, error: result.error.message };
  }

  return {
    status: result.status,
    output: result.stdout.replaceAll('\r\n', '\n')
      .replaceAll('^D\x08\x08', ''),
    error:  null
  };
}

/**
 * Runs the CLI with stdout and stderr pipes.
 *
 * @param {Array<string>} args The arguments.
 * @returns {{ status: ?number, stdout: string, stderr: string }} The result
 *   (`status` `null` if a signal ended it).
 */
function runOnPipe(args) {
  const result = childProcess.spawnSync(
    process.execPath, [FVI, ...args], {
      stdio:    ['ignore', 'pipe', 'pipe'],
      encoding: 'utf-8',
      env:      { PATH: process.env.PATH, TERM: 'xterm-256color' },
      timeout:  60_000
    });

  return {
    status: result.status, stdout: result.stdout, stderr: result.stderr
  };
}

/**
 * Finds why the tests here cannot run, if they cannot.
 *
 * @returns {?string} The reason, or `null` if they can run.
 */
function skipReason() {
  const probe = runOnTerminal([process.execPath, '-e',
    'process.stdout.write(String(process.stdout.isTTY))']);

  if (probe.error !== null) {
    return `\`script\` could not be run (${probe.error})`;
  } else if (probe.output !== 'true') {
    return `\`script\` gave no terminal (it wrote \`${probe.output}\`)`;
  }

  return null;
}

describe('stdout a terminal or a pipe', () => {
  const reason = skipReason();

  if (reason !== null) {
    test(`is skipped: ${reason}`, () => {
      expect(reason).not.toBeNull();
    });
    return;
  }

  const node = process.execPath;

  // No color and no layout, with the output still detected (which
  // `--tty=none` turns off).
  const PLAIN = '--tty={ color: @none, width: @none }';

  test('with `--incremental-writes=auto`, writes a value as it is made to a terminal', () => {
    const result = runOnTerminal([node, FVI, PLAIN,
      '--write-format=compact', `--read-value=${DEEP}`, '[(it)]']);

    expect(result.status).toBe(1);
    expect(result.output).toBe(`${'['.repeat(512)}\n${TOO_DEEP}`);
  });

  test('with `--incremental-writes=auto` and `--tty=none`, writes a value whole to a terminal', () => {
    const result = runOnTerminal([node, FVI, '--tty=none',
      '--write-format=compact', `--read-value=${DEEP}`, '[(it)]']);

    expect(result.status).toBe(1);
    expect(result.output).toBe(TOO_DEEP);
  });

  test('with `--incremental-writes=on` and `--tty=none`, starts no fresh line for the error', () => {
    const result = runOnTerminal([node, FVI, '--tty=none',
      '--incremental-writes=on', '--write-format=compact',
      `--read-value=${DEEP}`, '[(it)]']);

    expect(result.status).toBe(1);
    expect(result.output).toBe(`${'['.repeat(512)}${TOO_DEEP}`);
  });

  test('with `--incremental-writes=auto`, writes a value whole to a pipe', () => {
    expect(runOnPipe(['--tty=none', '--write-format=compact',
      `--read-value=${DEEP}`, '[(it)]'])).toStrictEqual({
      status: 1, stdout: '', stderr: TOO_DEEP
    });
  });

  test('with `--incremental-writes=off`, writes a value whole to a terminal', () => {
    const result = runOnTerminal([node, FVI, '--incremental-writes=off',
      PLAIN, '--write-format=compact', `--read-value=${DEEP}`, '[(it)]']);

    expect(result.status).toBe(1);
    expect(result.output).toBe(TOO_DEEP);
  });

  test('with `--incremental-writes=auto`, writes colored output to a terminal a line at a time', () => {
    const result = runOnTerminal([node, FVI, '--tty={ colorMode: @light }',
      '--write-format=json', '--read-value=[1.5, 2]']);

    expect(result.status).toBe(1);
    expect(result.output).toBe('[\n  \x1b[38;5;4m1.5\x1b[0m,\n'
      + '(value #1): Cannot write a value of class `Int` as JSON.\n');
  });

  test('lays out plain results at the terminal\'s width, and not with `--tty=none`', () => {
    const long  = `"${'0123456789'.repeat(1200)}"`;
    const args  = ['--write-format=compact', `--read-value=${long}`];
    const plain = runOnTerminal([node, FVI, '--tty={ color: @none }', ...args]);
    const none  = runOnTerminal([node, FVI, '--tty=none', ...args]);

    expect(plain.status).toBe(0);
    expect(plain.output).not.toContain('\x1b');

    // Every piece but the last ends with the continuation marker, and they
    // are all as wide as the terminal.
    const pieces = (plain.output ?? '').trimEnd().split('\n');
    const width  = pieces[0].length;

    expect(pieces.length).toBeGreaterThan(1);
    expect(width).toBeGreaterThanOrEqual(50);
    expect(width).toBeLessThanOrEqual(10000);
    for (const piece of pieces.slice(0, -1)) {
      expect(piece).toHaveLength(width);
      expect(piece.endsWith('\\')).toBe(true);
    }
    expect(pieces.map((piece, i) => {
      return (i === pieces.length - 1) ? piece : piece.slice(0, -1);
    }).join('')).toBe(long);

    expect(none.status).toBe(0);
    expect(none.output).toBe(`${long}\n`);
  });

  test('with `--write-to=/dev/tty` and stdout redirected, writes as it is made to the terminal', () => {
    const fvi    = [node, FVI, PLAIN, '--write-to=/dev/tty',
      '--write-format=compact', `--read-value=${DEEP}`, '[(it)]'];
    const result = runOnTerminal(['/bin/sh', '-c',
      `${fvi.map(shellQuoted).join(' ')} > /dev/null`]);

    expect(result.status).toBe(1);
    expect(result.output).toBe(`${'['.repeat(512)}\n${TOO_DEEP}`);
  });

  describe.each([['fvi', [FVI, '--no-read']], ['flan', [FLAN, '--eval']]])('an error message of `%s`', (name_unused, [cli, option]) => {
    const wrongIndex =
      'Index must be an `Int`; got a value of class `Symbol`.\n';

    test.each([
      ['after a printed string', PLAIN,
        'stdout.printStr("a"); [1][@x]',
        `a\n(program):1:23-29: ${wrongIndex}`],
      ['after text on stderr', PLAIN,
        'stdout.printStr("a\\n"); stderr.printStr("b"); [1][@x]',
        `a\nb\n(program):1:47-53: ${wrongIndex}`],
      ['after bytes', PLAIN,
        'stdout.writeBytes(#0x[41]); [1][@x]',
        `A\n(program):1:29-35: ${wrongIndex}`],
      ['after a value which cannot be written', PLAIN,
        'dataFormats.json.write(stdout, [1.5, 2], layout: @compact, incrementalWrites: true)',
        '[1.5,\n(program):1:1-83: Cannot write a value of class `Int` as JSON.\n'],
      ['with no newline after a whole line', PLAIN,
        'stdout.printStr("a\\n"); [1][@x]',
        `a\n(program):1:25-31: ${wrongIndex}`]
    ])('starts a line at a terminal, %s', (label_unused, tty, program, expected) => {
      const result = runOnTerminal([node, cli, tty, option, program]);

      expect(result).toStrictEqual(
        { status: 1, output: expected, error: null });
    });

    test('is written where the output leaves off, with `--tty=none`', () => {
      const result = runOnTerminal([node, cli, '--tty=none', option,
        'stdout.printStr("a"); [1][@x]']);

      expect(result.output).toBe(`a(program):1:23-29: ${wrongIndex}`);
    });

    test('is not written, nor a newline for it, once the program has closed `stderr`', () => {
      const result = runOnTerminal([node, cli, PLAIN, option,
        'stdout.printStr("a"); stderr.close(); [1][@x]']);

      expect(result).toStrictEqual({ status: 1, output: 'a', error: null });
    });

    test('has nothing before it if the program caught the error', () => {
      const result = runOnTerminal([node, cli, PLAIN, option,
        'try { dataFormats.json.write(stdout, [1.5, 2], layout: @compact, incrementalWrites: true) } catch { stdout.printStr(" caught") }']);

      expect(result).toStrictEqual(
        { status: 0, output: '[1.5, caught', error: null });
    });
  });

  test('with `--write-to` a file and stdout a terminal, writes whole and without color', () => {
    const dir  = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/fvi-test-`);
    const file = `${dir}/out.txt`;

    try {
      const deep = runOnTerminal([node, FVI, `--write-to=${file}`,
        '--write-format=compact', `--read-value=${DEEP}`, '[(it)]']);

      expect(deep.status).toBe(1);
      expect(deep.output).toBe(TOO_DEEP);
      expect(fs.readFileSync(file, 'utf-8')).toBe('');

      const plain = runOnTerminal([node, FVI, `--write-to=${file}`,
        '--tty={ colorMode: @light }', '--read-value=[1]']);

      expect(plain.status).toBe(0);
      expect(plain.output).toBe('');
      expect(fs.readFileSync(file, 'utf-8')).toBe('[\n  1\n]\n');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
