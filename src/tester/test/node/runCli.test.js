/**
 * Runs `run-cli.js` as a command over a small suite, with a stand-in for
 * `flan`, for which commands it reports as failures, and its exit status.
 */

import { spawnSync } from 'node:child_process';
import {
  chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync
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
 *   to print `ok` for.
 * @returns {{ status: ?number, lines: Array<string> }} The exit status, and the
 *   lines of the output.
 */
function run(args) {
  const flan  = join(dir, 'flan');
  const suite = join(dir, 'suite');

  mkdirSync(join(suite, 'a'), { recursive: true });
  writeFileSync(join(suite, PATH),
    args.map((arg) => `$ flan ${arg}\nok\n--\n`).join('\n'));
  writeFileSync(flan, FLAN);
  chmodSync(flan, 0o755);

  const { status, stdout } = spawnSync(execPath, [
    RUNNER, `--flan=${flan}`, '--flan-only', `--flan-system=${suite}`, suite
  ], { encoding: 'utf-8' });

  return { status, lines: stdout.split('\n') };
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
