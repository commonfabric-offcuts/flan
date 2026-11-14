/**
 * Runs the `fvi` CLI (`bin/fvi.js`) as a program with its output attached to a
 * pseudo-terminal, and with it attached to a pipe or a file, to check what it
 * decides by whether the output is a terminal, from the real descriptor rather
 * than a stand-in: that `--atomic-writes=auto` writes a value as it is made to
 * a terminal and whole otherwise, and that color follows the output, whether
 * the output is stdout or the file `--write-to` names (`/dev/tty`, with stdout
 * redirected; or a file, with stdout the terminal). The pseudo-terminal comes
 * from `script(1)`, which runs a command under one on macOS and on Linux (the
 * two take different arguments). Where there is no `script`, or no Node to run
 * a program from (in the browser), the tests are skipped, and one test, named
 * for the reason, stands in for them.
 */

/**
 * @type {?object} Node's `child_process` module, or `null` if this is not
 * Node.
 */
const CHILD_PROCESS =
  globalThis.process?.getBuiltinModule?.('node:child_process') ?? null;

/** @type {string} The path of the CLI, beside this package's tests. */
const FVI = decodeURIComponent(
  new globalThis.URL('../bin/fvi.js', import.meta.url).pathname);

/**
 * @type {string} A value nested as deep as FVAL1 writes; `[(value)]` makes it
 * one level too deep.
 */
const DEEP = `${'['.repeat(512)}${']'.repeat(512)}`;

/** @type {string} The error for a value one level too deep. */
const TOO_DEEP = 'fvi: --read-value #1: Cannot write the value: nesting too deep: more than 512 levels.\n';

/**
 * @type {?object} Node's `fs` module, or `null` if this is not Node.
 */
const FS = globalThis.process?.getBuiltinModule?.('node:fs') ?? null;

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
 * @returns {{ status: number, output: ?string, error: ?string }} The status
 *   and the output, or the reason the command could not be run.
 */
function runOnTerminal(command) {
  const args = (globalThis.process.platform === 'linux')
    ? ['-qec', command.map(shellQuoted).join(' '), '/dev/null']
    : ['-q', '/dev/null', ...command];
  const result = CHILD_PROCESS.spawnSync('script', args, {
    stdio:    ['ignore', 'pipe', 'pipe'],
    encoding: 'utf-8',
    env:      { PATH: globalThis.process.env.PATH, TERM: 'xterm-256color' },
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
 * @returns {{ status: number, stdout: string, stderr: string }} The result.
 */
function runOnPipe(args) {
  const result = CHILD_PROCESS.spawnSync(
    globalThis.process.execPath, [FVI, ...args], {
      stdio:    ['ignore', 'pipe', 'pipe'],
      encoding: 'utf-8',
      env:      { PATH: globalThis.process.env.PATH, TERM: 'xterm-256color' },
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
  if (CHILD_PROCESS === null) {
    return 'not in Node, so no program can be run';
  }

  const probe = runOnTerminal([globalThis.process.execPath, '-e',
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

  const node = globalThis.process.execPath;

  test('with `--atomic-writes=auto`, writes a value as it is made to a terminal', () => {
    const result = runOnTerminal([node, FVI, '--tty-color=off',
      '--write-format=compact', `--read-value=${DEEP}`, '[(value)]']);

    expect(result.status).toBe(1);
    expect(result.output).toBe(`${'['.repeat(512)}\n${TOO_DEEP}`);
  });

  test('with `--atomic-writes=auto`, writes a value whole to a pipe', () => {
    expect(runOnPipe(['--tty-color=off', '--write-format=compact',
      `--read-value=${DEEP}`, '[(value)]'])).toStrictEqual({
      status: 1, stdout: '', stderr: TOO_DEEP
    });
  });

  test('with `--atomic-writes=on`, writes a value whole to a terminal', () => {
    const result = runOnTerminal([node, FVI, '--atomic-writes=on',
      '--tty-color=off', '--write-format=compact', `--read-value=${DEEP}`,
      '[(value)]']);

    expect(result.status).toBe(1);
    expect(result.output).toBe(TOO_DEEP);
  });

  test('with `--atomic-writes=auto`, writes colored output to a terminal a line at a time', () => {
    const result = runOnTerminal([node, FVI, '--tty-color-mode=light',
      '--write-format=json', '--read-value=[1.5, 2]']);

    expect(result.status).toBe(1);
    expect(result.output).toBe('[\n  \x1b[38;5;4m1.5\x1b[0m,\n'
      + 'fvi: --read-value #1: Cannot write a value of type `int` as JSON.\n');
  });

  test('with `--write-to=/dev/tty` and stdout redirected, writes as it is made to the terminal', () => {
    const fvi    = [node, FVI, '--tty-color=off', '--write-to=/dev/tty',
      '--write-format=compact', `--read-value=${DEEP}`, '[(value)]'];
    const result = runOnTerminal(['/bin/sh', '-c',
      `${fvi.map(shellQuoted).join(' ')} > /dev/null`]);

    expect(result.status).toBe(1);
    expect(result.output).toBe(`${'['.repeat(512)}\n${TOO_DEEP}`);
  });

  test('with `--write-to` a file and stdout a terminal, writes whole and without color', () => {
    const dir  = FS.mkdtempSync(`${globalThis.process.env.TMPDIR ?? '/tmp'}/fvi-test-`);
    const file = `${dir}/out.txt`;

    try {
      const deep = runOnTerminal([node, FVI, `--write-to=${file}`,
        '--write-format=compact', `--read-value=${DEEP}`, '[(value)]']);

      expect(deep.status).toBe(1);
      expect(deep.output).toBe(TOO_DEEP);
      expect(FS.readFileSync(file, 'utf-8')).toBe('');

      const plain = runOnTerminal([node, FVI, `--write-to=${file}`,
        '--tty-color-mode=light', '--read-value=[1]']);

      expect(plain.status).toBe(0);
      expect(plain.output).toBe('');
      expect(FS.readFileSync(file, 'utf-8')).toBe('[\n  1\n]\n');
    } finally {
      FS.rmSync(dir, { recursive: true, force: true });
    }
  });
});
