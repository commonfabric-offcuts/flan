/**
 * Runs `tidy-cases.js` as a command, on suites in temporary directories. What
 * it decides to move is `CaseTidier.test.js`'s to test.
 */

import { spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync,
  statSync, writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execPath } from 'node:process';
import { fileURLToPath } from 'node:url';

/** The command. */
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)),
  '..', '..', 'conformance', 'tidy-cases.js');

/** A case with a file which belongs outside, and where it then is. */
const UNTIDY = '# H.\n\nf.flan:\n1\n2\n--\n\n$ x\n--\n';
const TIDY   = { 'a/a-1.txt': '# H.\n\n$ x\n--\n', 'a/a-1/f.flan': '1\n2\n' };

/** The directory of the running test. */
let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'flan-tidy-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/**
 * Writes files into the test's directory.
 *
 * @param {object} files The files' texts, by path.
 */
function write(files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

/**
 * Reads every file in the test's directory.
 *
 * @returns {object} The files' texts, by path.
 */
function readAll() {
  const result = {};

  for (const path of readdirSync(dir, { recursive: true }).map(String).sort()) {
    if (!statSync(join(dir, path)).isDirectory()) {
      result[path] = readFileSync(join(dir, path), 'utf-8');
    }
  }

  return result;
}

/**
 * Runs the command on the test's directory.
 *
 * @param {Array<string>} [args] The options.
 * @param {?number} [limit] The size in KiB past which writing a file fails, or
 *   `null` for no limit.
 * @returns {{ status: ?number, stdout: string, stderr: string }} The outcome.
 */
function run(args = [], limit = null) {
  const command = [execPath, SCRIPT, ...args, dir];
  const setup   = (limit === null)
    ? ''
    : `trap '' XFSZ; ulimit -f ${limit}; `;

  return spawnSync('bash', ['-c', `${setup}exec "$@"`, 'bash', ...command],
    { encoding: 'utf-8' });
}

test('tidies, and then has nothing to do', () => {
  write({ 'a/a-1.txt': UNTIDY });

  const first = run();

  expect(first.stdout).toContain('a/a-1.txt: Put in `a/a-1/`: f.flan');
  expect(first.status).toBe(0);
  expect(readAll()).toEqual(TIDY);

  const second = run();

  expect(second.stdout).toBe('All 1 case(s) are tidy.\n');
  expect(second.status).toBe(0);
  expect(readAll()).toEqual(TIDY);
});

test('moves files inline, and removes the empty directory', () => {
  write({ 'a/a-1.txt': '# H.\n\n$ x\n--\n', 'a/a-1/f.fval': '1\n' });

  expect(run().status).toBe(0);
  expect(readAll())
    .toEqual({ 'a/a-1.txt': '# H.\n\nf.fval:\n1\n--\n\n$ x\n--\n' });
  expect(existsSync(join(dir, 'a', 'a-1'))).toBe(false);
});

test('writes nothing with `--check`, and fails if a case is not tidy', () => {
  write({ 'a/a-1.txt': UNTIDY });

  const before = readAll();
  const result = run(['--check']);

  expect(result.stdout).toContain('a/a-1.txt: These belong in `a/a-1/`: f.flan');
  expect(result.status).toBe(1);
  expect(readAll()).toEqual(before);
  expect(readdirSync(join(dir, 'a'))).toEqual(['a-1.txt']);

  expect(run().status).toBe(0);
  expect(run(['--check']).status).toBe(0);
});

test('writes nothing if any case has a problem', () => {
  write({ 'a/a-1.txt': UNTIDY, 'a/a-2.txt': 'what?\n' });

  const before = readAll();
  const result = run();

  expect(result.stderr).toContain('a/a-2.txt:1: ');
  expect(result.stderr).toContain('1 case(s) with problems; nothing changed.');
  expect(result.status).toBe(1);
  expect(readAll()).toEqual(before);
});

test('says so when nothing matches `--only`', () => {
  write({ 'a/a-1.txt': UNTIDY });

  const result = run(['--only=zzz']);

  expect(result.stderr).toContain('No case to tidy matches `--only=zzz`.');
  expect(result.status).toBe(2);
});

describe('when a write fails', () => {
  /**
   * Checks a run in which writing a file fails partway, and the run after it.
   *
   * @param {string} source The case file's text.
   * @param {string} failing The path of the file which cannot be written.
   * @param {object} left The files which the failed run leaves.
   * @param {object} tidy The files which the next run leaves.
   */
  function expectRecovery(source, failing, left, tidy) {
    write({ 'a/a-1.txt': source });

    const failed = run([], 4);

    expect(failed.stderr).toContain(`${failing}: Cannot tidy this: `);
    expect(failed.stderr).toContain('Stopped, with 0 of 1 case(s) tidied.');
    expect(failed.stderr).not.toContain('    at ');
    expect(failed.status).toBe(1);
    expect(readAll()).toEqual(left);

    expect(run().status).toBe(0);
    expect(readAll()).toEqual(tidy);
  }

  test('leaves the case file whole, and the next run finishes', () => {
    const rest   = `${'$ x\n--\n'.repeat(2000)}`;
    const source = `f.flan:\n1\n2\n--\n${rest}`;
    const file   = { 'a/a-1/f.flan': '1\n2\n' };

    expectRecovery(source, 'a/a-1.txt',
      { 'a/a-1.txt': source, ...file }, { 'a/a-1.txt': rest, ...file });
  });

  test('leaves no part of a file of the case directory', () => {
    const long   = '1\n'.repeat(5000);
    const source = `f.flan:\n${long}--\n$ x\n--\n`;

    expectRecovery(source, 'a/a-1/f.flan', { 'a/a-1.txt': source },
      { 'a/a-1.txt': '$ x\n--\n', 'a/a-1/f.flan': long });
  });
});
