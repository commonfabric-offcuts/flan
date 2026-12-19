/**
 * Runs the diff tool as a command, for what it does with a suite's directory.
 * The comparison itself is tested by `Differ.test.js` and by
 * `flan/test/diffTool.test.js`.
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execPath } from 'node:process';
import { fileURLToPath } from 'node:url';

/** The built tester tree. */
const TESTER_DIR =
  join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The built JS tree, which is compared with itself. */
const TREE = join(TESTER_DIR, '..', 'flan-js');

describe('`--corpus-from`', () => {
  let dir = '';

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'flan-DiffTool-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /**
   * Writes files, and runs the tool with the directory of them as its suite.
   *
   * @param {object} files The files' texts, by path.
   * @returns {{ status: ?number, stdout: string, stderr: string }} The
   *   outcome.
   */
  function run(files) {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }

    return spawnSync(execPath, [
      join(TESTER_DIR, 'diff', 'run-diff.js'), `--baseline=${TREE}`,
      `--corpus-from=${dir}`, '--only=fval1-compact', TREE
    ], { encoding: 'utf-8' });
  }

  test('reads cases, with the other files of a case directory', () => {
    const result = run({
      'a/a-1/main.case.txt': 'x.fval:\n1\n--\n$ fvi < x.fval\n1\n--\n',
      'a/a-1/y.fval':        '2\n',
      'a/a-2.case.txt':      'x.fval:\n3\n--\n$ fvi < x.fval\n3\n--\n',
      'notes.txt':           'passed over\n'
    });

    expect(result.stderr).not.toContain('Left out');
    expect(result.stdout).toContain('corpus:   3 items');
    expect(result.status).toBe(0);
  });

  test.each`
    why                                        | files
    ${'is empty'}                              | ${{}}
    ${'has case files without a case\'s suffix'} | ${{ 'a/a-1.txt': '$ x\n--\n' }}
    ${'has no case file'}                      | ${{ 'a/a-1/x.fval': '1\n' }}
  `('fails for a directory which $why', ({ files }) => {
    const result = run(files);

    expect(result.stderr).toBe(
      `No conformance cases (<area>/<area>-<what>.case.txt or <area>/<area>-<what>/main.case.txt) under: ${dir}\n`);
    expect(result.stdout).toBe('');
    expect(result.status).toBe(2);
  });
});
