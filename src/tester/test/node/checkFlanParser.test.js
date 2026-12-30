/**
 * Runs `check-flan-parser.js` as a command, over a small project directory,
 * with a script in place of the `flan`: one which does what the program of
 * `src/examples/flan-parser/` would, going by a word in each text. (The check
 * itself, by a real `flan`, takes too long for a unit test, and is one of the
 * steps of `scripts/dev-check`.)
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

/** The script in place of the `flan`. */
const FAKE_FLAN = `
  const { readFileSync, writeSync } = require('node:fs');
  const [, all, form, ...names] = process.argv.slice(2);

  if (all !== '--all') {
    process.exit(3);
  }

  for (const name of names) {
    const text = readFileSync(name, 'utf-8');

    if (text.includes('LIMIT')) {
      writeSync(2, name + ':1:1: Too long.\\n');
      process.exit(1);
    } else if (text.includes('STOP')) {
      writeSync(2, 'project:flanParser:5:1: Too deep.\\n');
      process.exit(1);
    } else if (text.includes('DIFFER')) {
      writeSync(1, name + ': different: 1:1, at .body: 1, and 2\\n');
    } else {
      writeSync(1, name + ((form === '--form=module')
        ? ': refused by both\\n' : ': same\\n'));
    }
  }
`;

/** The project directory of the running test. */
let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'flan-parser-test-'));

  for (const name of ['conformance', 'docs', 'src']) {
    mkdirSync(join(dir, name));
  }

  writeFileSync(join(dir, 'flan.cjs'), FAKE_FLAN);
  writeFileSync(join(dir, 'docs', 'a.flan'), '=> 1\n');
  writeFileSync(join(dir, 'src', 'b.flan'), '=> 2\n');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/**
 * Runs the command on the test's directory.
 *
 * @param {ReadonlyArray<string>} args Its options.
 * @param {string} [flan] The script in place of the `flan`.
 * @returns {{ status: ?number, stdout: string, stderr: string }} The outcome.
 */
function run(args, flan = join(dir, 'flan.cjs')) {
  return spawnSync(execPath, [
    join(TESTER_DIR, 'flan-parser', 'check-flan-parser.js'), '--jobs=2',
    ...args, dir, execPath, flan
  ], { encoding: 'utf-8' });
}

describe('check-flan-parser.js', () => {
  test('passes where the parsers agree on every text', () => {
    const { status, stdout } = run(['--files']);

    expect(stdout).toMatch(/^2 files, each in every form, and 0 programs of the conformance suite /m);
    expect(stdout).toMatch(/^program: +2 same$/m);
    expect(stdout).toMatch(/^module: +2 refused by both$/m);
    expect(stdout).toMatch(/^The parser in Flan and the built-in one agree\.$/m);
    expect(status).toBe(0);
  });

  test('has the programs of the conformance suite too', () => {
    mkdirSync(join(dir, 'conformance', 'flan', 'a'), { recursive: true });
    writeFileSync(join(dir, 'conformance', 'flan', 'a', 'a-b.case.txt'), `
#
# A fixture.
#

$ flan --eval 'DIFFER +'
1
--
`);

    const { status, stdout } = run(['--files']);

    expect(stdout).toMatch(/^== conformance flan\/a\/a-b\.case\.txt:6\n {2}\| DIFFER \+$/m);
    expect(status).toBe(1);
  });

  test('fails where they do not agree, and shows the text', () => {
    writeFileSync(join(dir, 'src', 'c.flan'), 'DIFFER\n');

    const { status, stdout } = run(['--files']);

    expect(stdout).toMatch(/^program: +2 same, 1 different$/m);
    expect(stdout).toMatch(/^== src\/c\.flan\n {2}\| DIFFER\n[a-zA-Z, ]+: different: 1:1, at \.body: 1, and 2$/m);
    expect(stdout).toMatch(/^The parser in Flan and the built-in one do not agree\.$/m);
    expect(status).toBe(1);
  });

  test('goes on after a text past a limit of the built-in parser', () => {
    // The longest texts are the first.
    writeFileSync(join(dir, 'src', 'c.flan'), 'LIMIT and more\n');
    writeFileSync(join(dir, 'src', 'd.flan'), 'LIMIT and yet more\n');

    const { status, stdout } = run(['--files']);

    expect(stdout).toMatch(/^program: +2 same, 2 not compared$/m);
    expect(status).toBe(0);
  });

  test('fails at a text which stops the parser in Flan, and goes on', () => {
    writeFileSync(join(dir, 'src', 'c.flan'), 'STOP and more\n');

    const { status, stdout } = run(['--files']);

    expect(stdout).toMatch(/^program: +2 same, 1 stopped$/m);
    expect(stdout).toMatch(/: stopped: project:flanParser:5:1: Too deep\.$/m);
    expect(status).toBe(1);
  });

  test('ends early where the parser in Flan stops at every text', () => {
    for (let i = 0; i < 100; i++) {
      writeFileSync(join(dir, 'src', `x${i}.flan`), `STOP ${i}\n`);
    }

    const { status, stdout, stderr } = run(['--files']);

    expect(stdout).toMatch(/ 2[0-9] stopped$/m);
    expect(stderr).toMatch(/^Ended early, after [0-9]+ of 408 comparisons: too many texts stop the parser in Flan\.$/m);
    expect(status).toBe(1);
  });

  test('fails at once where the `flan` goes away during the check', () => {
    const flan = join(dir, 'gone.cjs');

    // It removes itself as it is given the first texts.
    writeFileSync(flan, `
      if (process.argv.length > 4) {
        require('node:fs').rmSync(__filename, { force: true });
        process.exit(1);
      }
    `);

    const { status, stderr } = run(['--files'], flan);

    expect(stderr).toMatch(/^Cannot compare the parsers: .*gone\.cjs/s);
    expect(status).toBe(1);
  });

  test('fails where the program does not run at all', () => {
    const { status, stderr } = run(['--files'], join(dir, 'florp.cjs'));

    expect(stderr).toMatch(/Cannot compare the parsers: .*florp\.cjs/s);
    expect(status).toBe(1);
  });

  test('compares texts which it makes', () => {
    const { status, stdout } = run(['--generate', '--seed=1', '--count=1']);

    expect(stdout).toMatch(/^[0-9]+ texts made from the seed 1 /m);
    expect(status).toBe(0);
  });

  test('refuses an option which it does not have', () => {
    expect(run(['--florp']).status).toBe(2);
    expect(run(['--seed=x']).status).toBe(2);
  });
});
