/**
 * Runs `run-cli.js` as a command over a small suite, with a stand-in for
 * `flan`, for which commands it reports as failures, and its exit status.
 */

import { spawnSync } from 'node:child_process';
import {
  chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execPath } from 'node:process';
import { fileURLToPath } from 'node:url';

/** The runner, in the built tester tree. */
const RUNNER = join(dirname(fileURLToPath(import.meta.url)),
  '..', '..', 'conformance', 'run-cli.js');

/** A stand-in for `flan`, which does what its argument says. */
const FLAN = `#!/bin/bash
case "$1" in
    right)  echo ok ;;
    wrong)  echo no ;;
    fails)  echo ok; exit 1 ;;
    writes) echo ok; echo 'Oh no.' 1>&2 ;;
    killed) kill -9 $$ ;;
esac
`;

/** The case's path. */
const PATH = 'a/a-one.case.txt';

let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'flan-run-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/**
 * Runs the runner over a suite of one case.
 *
 * @param {Array<string>} args What each command gives `flan`, and is expected
 *   to print `ok` for, after any `requires` line it is to have, with a line
 *   break.
 * @param {...string} options More options for the runner.
 * @returns {{ status: ?number, lines: Array<string>, stderr: string, text:
 *   string }} The exit status, the lines of the output, what there is on
 *   stderr, and the case file's text afterwards.
 */
function run(args, ...options) {
  const flan  = join(dir, 'flan');
  const suite = join(dir, 'suite');

  mkdirSync(join(suite, 'a'), { recursive: true });
  writeFileSync(join(suite, PATH),
    args.map((arg) => arg.replace(/(.*)$/, '$ flan $1\nok\n--\n'))
      .join('\n'));
  writeFileSync(flan, FLAN);
  chmodSync(flan, 0o755);

  const { status, stdout, stderr } = spawnSync(execPath, [
    RUNNER, `--flan=${flan}`, '--flan-only', `--flan-system=${suite}`,
    ...options, suite
  ], { encoding: 'utf-8' });

  return {
    status, lines: stdout.split('\n'), stderr,
    text: readFileSync(join(suite, PATH), 'utf-8')
  };
}

test('exits with status 0 if every command does as expected', () => {
  const { status, lines } = run(['right', 'right']);

  expect(status).toBe(0);
  expect(lines).toContainEqual(
    expect.stringContaining('2 case(s) in 1 file(s); 2 passed, 0 failed.'));
});

test.each`
  arg         | problem
  ${'wrong'}  | ${'stdout differs'}
  ${'fails'}  | ${'exit status 1; expected 0'}
  ${'writes'} | ${'stderr differs'}
  ${'killed'} | ${'terminated by signal'}
`('reports `flan $arg`, and exits with status 1', ({ arg, problem }) => {
  const { status, lines } = run(['right', arg]);

  expect(status).toBe(1);
  expect(lines).toContain(`FAIL ${PATH}:5`);
  expect(lines).toContainEqual(
    expect.stringMatching(`^  problem: ${problem}`));
  expect(lines).toContain(`  command: flan ${arg}`);
  expect(lines).toContainEqual(
    expect.stringContaining('2 case(s) in 1 file(s); 1 passed, 1 failed.'));
});

describe('a command which requires something of its host', () => {
  const ARGS = [
    'right', 'requires nonUtf8Args\nwrong',
    'requires nonUtf8Args readOnlyStdoutErrors\nwrong'
  ];

  test('is run as any other where the host lacks nothing', () => {
    const { status, lines } = run(ARGS);

    expect(status).toBe(1);
    expect(lines).toContain(`FAIL ${PATH}:6`);
    expect(lines).toContainEqual(
      expect.stringContaining('3 case(s) in 1 file(s); 1 passed, 2 failed.'));
  });

  test('is skipped where the host lacks it, and counted for each', () => {
    const { status, lines } =
      run(ARGS, '--host-lacks=nonUtf8Args,readOnlyStdoutErrors');

    expect(status).toBe(0);
    expect(lines).toContainEqual(
      expect.stringContaining('1 case(s) in 1 file(s); 1 passed, 0 failed.'));
    expect(lines).toContain(
      'Skipped 2 command(s) which require `nonUtf8Args`: the host lacks it.');
    expect(lines).toContain('Skipped 1 command(s) which require '
      + '`readOnlyStdoutErrors`: the host lacks it.');
  });

  test('is a failure if it passes where the host is said to lack it', () => {
    const { status, lines } = run(
      ['right', 'requires nonUtf8Args\nright'], '--host-lacks=nonUtf8Args');

    expect(status).toBe(1);
    expect(lines).toContain(`FAIL ${PATH}:6`);
    expect(lines).toContain('  problem: passes, and yet it requires what the '
      + 'host is said to lack: nonUtf8Args');
    expect(lines).toContainEqual(
      expect.stringContaining('2 case(s) in 1 file(s); 1 passed, 1 failed.'));
  });

  test('keeps its expectation in an update where the host lacks it', () => {
    const { status, text } = run(
      ['wrong', 'requires nonUtf8Args\nwrong'], '--host-lacks=nonUtf8Args',
      '--update');

    expect(status).toBe(0);
    expect(text).toBe('$ flan wrong\nno\n--\n\n'
      + 'requires nonUtf8Args\n$ flan wrong\nok\n--\n');
  });

  test('has to be of a need which there is', () => {
    const { status, stderr } = run(['right'], '--host-lacks=nope');

    expect(status).toBe(2);
    expect(stderr).toBe('`--host-lacks`: Unknown need: `nope`. There are '
      + '`nonUtf8Args` and `readOnlyStdoutErrors`.\n');
  });
});
