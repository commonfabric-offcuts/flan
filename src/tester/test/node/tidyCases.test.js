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
const TIDY   = {
  'a/a-1/main.case.txt': '# H.\n\n$ x\n--\n',
  'a/a-1/f.flan':        '1\n2\n'
};

/** A case with a file which belongs inline, and where it then is. */
const SPLIT  = {
  'a/a-1/main.case.txt': '# H.\n\n$ x\n--\n',
  'a/a-1/f.fval':        '1\n'
};
const JOINED = { 'a/a-1.case.txt': '# H.\n\nf.fval:\n1\n--\n\n$ x\n--\n' };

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
 * @param {Array<string>} [nodeArgs] Options for Node itself.
 * @returns {{ status: ?number, stdout: string, stderr: string }} The outcome.
 */
function run(args = [], limit = null, nodeArgs = []) {
  const command = [execPath, ...nodeArgs, SCRIPT, ...args, dir];
  const setup   = (limit === null)
    ? ''
    : `trap '' XFSZ; ulimit -f ${limit}; `;

  return spawnSync('bash', ['-c', `${setup}exec "$@"`, 'bash', ...command],
    { encoding: 'utf-8' });
}

test('tidies, and then has nothing to do', () => {
  write({ 'a/a-1.case.txt': UNTIDY });

  const first = run();

  expect(first.stdout).toContain('a/a-1: Put beside `main.case.txt`: f.flan');
  expect(first.status).toBe(0);
  expect(readAll()).toEqual(TIDY);

  const second = run();

  expect(second.stdout).toBe('All 1 case(s) are tidy.\n');
  expect(second.status).toBe(0);
  expect(readAll()).toEqual(TIDY);
});

test('moves files inline', () => {
  write(SPLIT);

  const result = run();

  expect(result.stdout).toContain('a/a-1: Put in `a-1.case.txt`: f.fval');
  expect(result.status).toBe(0);
  expect(readAll()).toEqual(JOINED);
  expect(readdirSync(join(dir, 'a'))).toEqual(['a-1.case.txt']);
});

test('makes a case directory with nothing else in it a single file', () => {
  const [source] = Object.values(JOINED);

  write({ 'a/a-1/main.case.txt': source });

  const check = run(['--check']);

  expect(check.stdout)
    .toContain('a/a-1: This belongs in a single file, `a-1.case.txt`.');
  expect(check.status).toBe(1);
  expect(readAll()).toEqual({ 'a/a-1/main.case.txt': source });

  const result = run();

  expect(result.stdout)
    .toContain('a/a-1: Put in a single file, `a-1.case.txt`.');
  expect(result.status).toBe(0);
  expect(readAll()).toEqual(JOINED);
});

test('writes nothing with `--check`, and fails if a case is not tidy', () => {
  write({ 'a/a-1.case.txt': UNTIDY });

  const before = readAll();
  const result = run(['--check']);

  expect(result.stdout).toContain('a/a-1: These belong beside `main.case.txt`: f.flan');
  expect(result.status).toBe(1);
  expect(readAll()).toEqual(before);

  expect(run().status).toBe(0);
  expect(run(['--check']).status).toBe(0);
});

test('writes nothing if any case has a problem', () => {
  write({ 'a/a-1.case.txt': UNTIDY, 'a/a-2.case.txt': 'what?\n' });

  const before = readAll();
  const result = run();

  expect(result.stderr).toContain('a/a-2.case.txt:1: ');
  expect(result.stderr).toContain('1 case(s) with problems; nothing changed.');
  expect(result.status).toBe(1);
  expect(readAll()).toEqual(before);
});

test('says so when nothing matches `--only`', () => {
  write({ 'a/a-1.case.txt': UNTIDY });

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
    write({ 'a/a-1.case.txt': source });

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

    expectRecovery(source, 'a/a-1/main.case.txt',
      { 'a/a-1/main.case.txt': source, ...file }, { 'a/a-1/main.case.txt': rest, ...file });
  });

  test('leaves no part of a file beside the case file', () => {
    const long   = '1\n'.repeat(5000);
    const source = `f.flan:\n${long}--\n$ x\n--\n`;

    expectRecovery(source, 'a/a-1/f.flan', { 'a/a-1/main.case.txt': source },
      { 'a/a-1/main.case.txt': '$ x\n--\n', 'a/a-1/f.flan': long });
  });
});

describe('when a run is cut short between two of its steps', () => {
  /** The exit status of a run which is cut short. */
  const CUT_STATUS = 99;

  /**
   * Makes the option for Node to end the process, with nothing cleaned up, in
   * place of a step which changes what is on disk.
   *
   * @param {number} count How many steps to let pass first.
   * @returns {string} The option.
   */
  function cutAfter(count) {
    const script = `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      let left = ${count};
      for (const name of
        ['mkdirSync', 'openSync', 'renameSync', 'rmSync', 'rmdirSync']) {
        const original = fs[name];
        fs[name] = (path, ...rest) => {
          if (String(path).startsWith(${JSON.stringify(dir)}) && (left-- === 0)) {
            process.exit(${CUT_STATUS});
          }
          return original(path, ...rest);
        };
      }
      syncBuiltinESMExports();`;

    return `--import=data:text/javascript,${encodeURIComponent(script)}`;
  }

  test.each`
    what                        | before                             | after     | steps
    ${'moves files out'}        | ${{ 'a/a-1.case.txt': UNTIDY }}    | ${TIDY}   | ${5}
    ${'moves files in'}         | ${SPLIT}                           | ${JOINED} | ${5}
    ${'only changes the form'}  | ${{ 'a/a-1/main.case.txt': JOINED['a/a-1.case.txt'] }} | ${JOINED} | ${2}
  `('the next run finishes one which $what', ({ before, after, steps }) => {
    const temporary = join(dir, 'a', 'a-1', '.main.case.txt.tidying');

    for (let count = 0; count <= steps; count++) {
      rmSync(join(dir, 'a'), { recursive: true, force: true });
      write(before);

      expect(run([], null, [cutAfter(count)]).status)
        .toBe((count === steps) ? 0 : CUT_STATUS);

      // The documented way on from a temporary file.
      if (existsSync(temporary)) {
        expect(run().stderr).toContain('Delete it');
        rmSync(temporary);
      }

      expect(run().status).toBe(0);
      expect(readAll()).toEqual(after);
    }
  });
});
