import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ShellHarness } from 'flan-tester/conformance/ShellHarness.js';

const HAS_PYTHON = (spawnSync('python3', ['--version']).status === 0);

(HAS_PYTHON ? describe : describe.skip)('session', () => {
  let runDir  = '';
  /** @type {ShellHarness} */
  let harness;

  beforeAll(async () => {
    runDir  = await mkdtemp(join(tmpdir(), 'flan-session-test-'));
    harness = await ShellHarness.make(runDir, ['true']);
  });

  afterAll(async () => {
    await rm(runDir, { recursive: true, force: true });
  });

  /**
   * Runs a shell script as the command of `session`, with a terminal in line
   * mode, whose driver echoes what is typed.
   *
   * @param {string} script The script.
   * @param {...string} steps The steps.
   * @returns {Promise<{ status: ?number, stdout: string, stderr: string }>} The
   *   outcome.
   */
  const run = async (script, ...steps) => {
    const words  = ['sh', '-c', script, '--', ...steps];
    const result = await harness.run(
      `TERM=dumb session ${words.map(ShellHarness.shellQuote).join(' ')}`,
      runDir);

    return {
      status: result.status,
      stdout: result.stdout.toString('utf-8'),
      stderr: result.stderr.toString('utf-8')
    };
  };

  test('shows the terminal from the first prompt on, and gives the status', async () => {
    const script =
      'echo hello; printf "> "; read x; echo "got $x"; printf "> "; read x; exit 7';

    expect(await run(script, 'abc', 'Enter', 'Enter')).toEqual({
      status: 7, stdout: '> abc\ngot abc\n>\n', stderr: ''
    });
  });

  test('shows what control sequences leave', async () => {
    const script = [
      'printf "> "; read x',
      // Over what is there, and up a row.
      'printf "12345\\r\\033[2Cx\\033[K\\r\\nsecond\\033[1A\\rZ\\033[1B\\r\\n"',
      // A color, and a clearing, which keeps what was there.
      'printf "\\033[31mred\\033[0m\\033[H\\033[2Jlast\\r\\n"'
    ].join('; ');

    expect((await run(script, 'Enter')).stdout)
      .toBe('>\nZ2x\nsecond\nred\nlast\n');
  });

  test('goes on in the next row at the right edge', async () => {
    const script = 'printf "> "; read x; printf "%081d" 5';

    expect((await run(script, 'Enter')).stdout)
      .toBe(`>\n${'0'.repeat(80)}\n5\n`);
  });

  test('gives 128 and the number of a signal which ends the command', async () => {
    expect(await run('printf "> "; sleep 30', 'SIGTERM'))
      .toEqual({ status: 143, stdout: '>\n', stderr: '' });
  });

  test.each([
    ['the command ends before a step', 'printf "> "; read x', ['Enter', 'a'],
      'The session ended before a prompt.'],
    ['the command ends before its first prompt', 'echo hi', [],
      'The session ended before its first prompt.'],
    ['a line does not come', 'printf "> "; read x; echo other',
      ['Enter', 'Line:this'],
      'The session ended before the line `this`.'],
    ['a signal comes after something typed', 'printf "> "; read x',
      ['a', 'SIGTERM'],
      '`SIGTERM` must come at a new prompt, or after a `Line:` or `At:`.'],
    ['a control sequence is not known', 'printf "> "; read x; printf "\\033[5G"',
      ['Enter'], 'Cannot show the control sequence `ESC [ 5G`.'],
    ['the terminal is left in another mode', 'stty -echo; printf "> "; read x',
      ['Enter'], 'It left the terminal in another mode.']
  ])('fails where %s', async (when_unused, script, steps, message) => {
    const { status, stderr } = await run(script, ...steps);

    expect({ status, stderr })
      .toEqual({ status: 125, stderr: `session: ${message}\n` });
  });
});
