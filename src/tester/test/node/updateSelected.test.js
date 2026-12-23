/**
 * Runs `run-cli.js --update` as a command over a small suite, with stand-ins
 * for `fvi` and `flan`, for what an update does where the run's options leave
 * out some of a file's commands. The rewriting itself is tested by
 * `CaseUpdater.test.js`.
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

/** The case's path. */
const PATH = 'a/a-one.case.txt';

let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'flan-update-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/**
 * Makes the text of a case file which has a command of each tool twice.
 *
 * @param {Array<string>} outputs What each command is expected to print.
 * @returns {string} The text.
 */
const caseText = (outputs) =>
  ['fvi 1', 'flan 1', 'fvi 2', 'flan 2']
    .map((command, i) => `$ ${command}\n${outputs[i]}\n--\n`)
    .join('\n');

/**
 * Updates a suite of one case, whose every expectation is `old`, with tools
 * which each print their name.
 *
 * @param {...string} options The options which select commands.
 * @returns {{ status: ?number, stderr: string, text: string }} The outcome, and
 *   the case file's text afterwards.
 */
const update = (...options) => {
  const suite = join(dir, 'suite');

  mkdirSync(join(suite, 'a'), { recursive: true });
  writeFileSync(join(suite, PATH), caseText(['old', 'old', 'old', 'old']));

  for (const name of ['fvi', 'flan']) {
    writeFileSync(join(dir, name), `#!/bin/bash\necho ${name}\n`);
    chmodSync(join(dir, name), 0o755);
  }

  const { status, stderr } = spawnSync(execPath, [
    RUNNER, '--update', `--flan=${join(dir, 'flan')}`,
    `--flan-system=${suite}`, ...options, suite, join(dir, 'fvi')
  ], { encoding: 'utf-8' });

  return { status, stderr, text: readFileSync(join(suite, PATH), 'utf-8') };
};

test('updates every command of a file by default, and with `--only`', () => {
  for (const options of [[], ['--only=a-one']]) {
    expect(update(...options)).toStrictEqual(
      { status: 0, stderr: '', text: caseText(['fvi', 'flan', 'fvi', 'flan']) });
  }
});

test('updates only the `flan` commands with `--flan-only`', () => {
  expect(update('--flan-only')).toStrictEqual(
    { status: 0, stderr: '', text: caseText(['old', 'flan', 'old', 'flan']) });
});

test('updates only the command which `--only-file` selects by its line', () => {
  const list = join(dir, 'list.txt');

  writeFileSync(list, `${PATH}:9\n`);

  expect(update(`--only-file=${list}`)).toStrictEqual(
    { status: 0, stderr: '', text: caseText(['old', 'old', 'fvi', 'old']) });
});
