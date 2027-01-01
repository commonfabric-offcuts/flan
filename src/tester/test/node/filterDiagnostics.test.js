/**
 * Runs `filter-diagnostics.js` as a command, as `scripts/dev-typecheck` does,
 * over what a compiler might write and the status it might exit with, for what
 * passes and what fails.
 */

import { spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execPath } from 'node:process';
import { fileURLToPath } from 'node:url';

/** The script, in the built tester tree. */
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)),
  '..', '..', 'typecheck', 'filter-diagnostics.js');

/** The directories which the script takes to be there, besides `tester`. */
const DIRS = ['data-model', 'flan-ast', 'std-builtins', 'std-core'];

/** A diagnostic which is suppressed, and one which is not. */
const SUPPRESSED = 'flan-js/a.js(1,2): error TS18046: \'e\' is of type \'unknown\'.';
const KEPT       = 'flan-js/a.js(3,4): error TS2322: Type \'x\' is wrong.';

let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'flan-typecheck-'));
  for (const name of DIRS) {
    mkdirSync(join(dir, 'flan-js', name, 'export'), { recursive: true });
  }
  mkdirSync(join(dir, 'tester'));
  writeFileSync(join(dir, 'baseline.json'), '{ "dispatch": 0, "nullability": 1 }');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/**
 * Runs the script.
 *
 * @param {number} tscStatus The compiler's status.
 * @param {Array<string>} lines The lines which the compiler wrote.
 * @param {...string} options Options of the script.
 * @returns {{ status: ?number, stdout: string }} The outcome.
 */
function run(tscStatus, lines, ...options) {
  const { status, stdout } = spawnSync(execPath, [
    SCRIPT, ...options, dir, join(dir, 'baseline.json'), String(tscStatus)
  ], { encoding: 'utf-8', input: `${lines.join('\n')}\n` });

  return { status, stdout };
}

test.each`
  label                                  | tscStatus | lines
  ${'no diagnostic'}                     | ${0}      | ${[]}
  ${'a suppressed one'}                  | ${2}      | ${[SUPPRESSED]}
  ${'a suppressed one of several lines'} | ${1}      | ${[SUPPRESSED, '  More.']}
`('passes with $label', ({ tscStatus, lines }) => {
  expect(run(tscStatus, lines).status).toBe(0);
});

test('fails with a diagnostic which is kept, and shows it', () => {
  const { status, stdout } = run(2, [SUPPRESSED, KEPT]);

  expect(status).toBe(1);
  expect(stdout).toBe(`${KEPT}\nTypecheck: 1 kept, 1 suppressed `
    + '(dispatch 0, nullability 1); baseline OK.\n');
});

test.each`
  label                                      | tscStatus | lines
  ${'there is no compiler'}                  | ${127}    | ${['bash: tsc: No such file or directory']}
  ${'it is killed'}                          | ${137}    | ${[]}
  ${'it is killed after a diagnostic'}       | ${137}    | ${[SUPPRESSED]}
  ${'it crashes'}                            | ${1}      | ${['TypeError: x', '    at f (a.js:1:2)']}
  ${'it reports an error with no place'}     | ${2}      | ${['error TS18003: No inputs.']}
  ${'it reports one of those and a usual one'} | ${2}    | ${[SUPPRESSED, 'error TS5023: Unknown.']}
  ${'it reports errors, and has status 0'}   | ${0}      | ${[SUPPRESSED]}
`('fails if $label, and shows what it wrote', ({ tscStatus, lines }) => {
  const { status, stdout } = run(tscStatus, lines);

  expect(status).toBe(1);
  expect(stdout).toContain(lines.join('\n'));
  expect(stdout).toContain('Typecheck: the compiler failed: it ');
});

test('writes no baseline if the compiler failed', () => {
  const path   = join(dir, 'baseline.json');
  const before = readFileSync(path, 'utf-8');

  expect(run(127, [], '--update-baseline').status).toBe(1);
  expect(readFileSync(path, 'utf-8')).toBe(before);

  rmSync(path);
  expect(run(127, [], '--update-baseline').status).toBe(1);
  expect(existsSync(path)).toBe(false);
});
