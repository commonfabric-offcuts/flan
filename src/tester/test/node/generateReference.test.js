/**
 * Runs `generate-reference.js` as a command, over the built JS tree, in a
 * project directory of its own. What the pages hold is
 * `ReferenceRenderer.test.js`'s to test.
 */

import { spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execPath } from 'node:process';
import { fileURLToPath } from 'node:url';

/** The built tester tree. */
const TESTER_DIR =
  join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The project directory of the running test. */
let dir = '';

/** The directory of the reference in it. */
let referenceDir = '';

beforeEach(() => {
  dir          = mkdtempSync(join(tmpdir(), 'flan-reference-'));
  referenceDir = join(dir, 'docs', 'reference');
  mkdirSync(join(dir, 'out'));
  symlinkSync(join(TESTER_DIR, '..', 'flan-js'), join(dir, 'out', 'flan-js'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/**
 * Runs the command on the test's directory.
 *
 * @param {...string} args The options.
 * @returns {{ status: ?number, stdout: string, stderr: string }} The outcome.
 */
function run(...args) {
  return spawnSync(execPath,
    [join(TESTER_DIR, 'reference', 'generate-reference.js'), ...args, '.'],
    { cwd: dir, encoding: 'utf-8' });
}

test('writes pages which `--check` finds up to date', () => {
  expect(run()).toMatchObject({ status: 0, stdout: '', stderr: '' });
  expect(existsSync(join(referenceDir, 'core', 'options.md'))).toBe(true);
  expect(run('--check'))
    .toMatchObject({ status: 0, stdout: 'Reference: up to date.\n' });
});

test('`--check` reports each file which is not as it should be', () => {
  run();

  const changed = join(referenceDir, 'README.md');
  const missing = join(referenceDir, 'core', 'options.md');
  const extra   = join(referenceDir, 'sys', 'nope.md');

  writeFileSync(changed, 'changed');
  rmSync(missing);
  writeFileSync(extra, 'extra');

  const { status, stdout } = run('--check');

  expect(status).toBe(1);
  expect(stdout.split('\n').map((line) => line.split('. ')[0])).toStrictEqual([
    'FAIL `docs/reference/README.md`: out of date',
    'FAIL `docs/reference/core/options.md`: missing',
    'FAIL `docs/reference/sys/nope.md`: left over',
    ''
  ]);

  // It changed nothing, and a run without `--check` puts all of it right.
  expect(readFileSync(changed, 'utf-8')).toBe('changed');
  expect(run().status).toBe(0);
  expect(existsSync(extra)).toBe(false);
  expect(run('--check').status).toBe(0);
});

test('`--check` reports every file where there are none', () => {
  const { status, stdout } = run('--check');

  expect(status).toBe(1);
  expect(stdout).toContain('FAIL `docs/reference/README.md`: missing');
  expect(existsSync(referenceDir)).toBe(false);
});

test('reports a usage problem', () => {
  expect(run('x')).toMatchObject({ status: 2 });
});
