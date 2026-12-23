/**
 * Runs `run-cli.js` as a command over a small suite, with a stand-in for
 * `flan`, for what `--xfail-update` writes and reports. The list itself is
 * tested by `ExpectedFailures.test.js`.
 */

import { spawnSync } from 'node:child_process';
import {
  chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execPath } from 'node:process';
import { fileURLToPath } from 'node:url';

import { ExpectedFailures } from 'flan-tester/conformance/ExpectedFailures.js';

/** The runner, in the built tester tree. */
const RUNNER = join(dirname(fileURLToPath(import.meta.url)),
  '..', '..', 'conformance', 'run-cli.js');

/** A stand-in for `flan`, which does what its argument says. */
const FLAN = `#!/bin/bash
case "$1" in
    pass*)  echo ok ;;
    wrong*) echo no ;;
    lacks*) echo '(program):1:2-3: Classes are not supported yet.' 1>&2; exit 1 ;;
esac
`;

/** The commands of the suite's one case. */
const COMMANDS =
  ['flan pass-listed', 'flan lacks-listed', 'flan lacks', 'flan pass'];

/** The case's path. */
const PATH = 'a/a-one.case.txt';

let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'flan-xfail-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/**
 * Runs the runner over a suite, with a list of the commands named `listed`.
 *
 * @param {Array<string>} commands The suite's commands, each expected to print
 *   `ok`.
 * @param {...string} options More options.
 * @returns {{ status: ?number, stdout: string, list: Array<string> }} The
 *   outcome, and the list's entries afterwards, each as its command and reason.
 */
function run(commands, ...options) {
  const list  = join(dir, 'xfail.txt');
  const flan  = join(dir, 'flan');
  const suite = join(dir, 'suite');
  const files = [{ path: PATH, commands: commands.map((text) => ({ text })) }];
  const ids   = ExpectedFailures.idsOf(files[0].commands);

  mkdirSync(join(suite, 'a'), { recursive: true });
  writeFileSync(join(suite, PATH),
    commands.map((c) => `$ ${c}\nok\n--\n`).join('\n'));
  writeFileSync(flan, FLAN);
  chmodSync(flan, 0o755);
  writeFileSync(list, ExpectedFailures.parse('').rewrite(files,
    (_path_unused, id) =>
      (commands[ids.indexOf(id)].includes('listed') ? 'needs x' : null)));

  const { status, stdout } = spawnSync(execPath, [
    RUNNER, `--flan=${flan}`, '--flan-only', `--xfail-file=${list}`,
    `--flan-system=${suite}`, ...options, suite
  ], { encoding: 'utf-8' });

  return {
    status,
    stdout,
    list: readFileSync(list, 'utf-8').trim().split('\n')
      .map((l) => l.replace(/^\S+: (.*) \[.*?\] /, '$1: '))
  };
}

test('fails without `--xfail-update`, and leaves the list as it is', () => {
  const { status, list } = run(COMMANDS);

  expect(status).toBe(1);
  expect(list).toStrictEqual(
    ['flan pass-listed: needs x', 'flan lacks-listed: needs x']);
});

test('writes the list which holds, updating stale reasons, and passes', () => {
  const { status, list } = run(COMMANDS, '--xfail-update');

  expect(status).toBe(0);
  expect(list).toStrictEqual([
    'flan lacks-listed: Classes are not supported yet',
    'flan lacks: Classes are not supported yet'
  ]);
});

test('reports a failure of another kind, and does not add it', () => {
  const { status, stdout, list } =
    run([...COMMANDS, 'flan wrong'], '--xfail-update');

  expect(status).toBe(1);
  expect(stdout).toContain('command: flan wrong');
  expect(list.some((l) => l.includes('wrong'))).toBe(false);
});

test('reports a listed command which fails in another way, and keeps it', () => {
  const { status, stdout, list } = run(['flan wrong-listed'], '--xfail-update');

  expect(status).toBe(1);
  expect(stdout).toContain('command: flan wrong-listed');
  expect(list).toStrictEqual(['flan wrong-listed: needs x']);
});

test('`--xfail-without` allows an unblocked command to pass or hit another unsupported diagnostic', () => {
  const { status: passStatus } =
    run(['flan pass-listed', 'flan lacks-listed'], '--xfail-without=needs x');

  expect(passStatus).toBe(0);

  const { status: failStatus } =
    run(['flan wrong-listed'], '--xfail-without=needs x');

  expect(failStatus).toBe(1);
});
