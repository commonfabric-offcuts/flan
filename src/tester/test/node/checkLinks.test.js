/**
 * Runs `check-links.js` as a command, over the built JS tree, in a project
 * directory of its own, which has the system's Flan.
 */

import { spawnSync } from 'node:child_process';
import {
  cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execPath } from 'node:process';
import { fileURLToPath } from 'node:url';

/** The built tester tree. */
const TESTER_DIR =
  join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The project's directory. */
const PROJECT_DIR = join(TESTER_DIR, '..', '..');

/** The path of the skeleton of `Vat`, in either project. */
const VAT = 'src/flan-system/skeletons/core/base/Vat.flan';

/** The project directory of the running test. */
let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'flan-links-'));
  mkdirSync(join(dir, 'out'));
  symlinkSync(join(TESTER_DIR, '..', 'flan-js'), join(dir, 'out', 'flan-js'));

  // The docs and the archive are what the doc comments link to. Their own
  // links are not read, since they are beyond a symlink.
  symlinkSync(join(PROJECT_DIR, 'docs'), join(dir, 'docs'));
  symlinkSync(join(PROJECT_DIR, 'archive'), join(dir, 'archive'));

  // The code which the catalog of runtime errors is made from.
  mkdirSync(join(dir, 'src'));
  symlinkSync(join(PROJECT_DIR, 'src', 'flan-js'), join(dir, 'src', 'flan-js'));
  cpSync(join(PROJECT_DIR, 'src', 'flan-system'),
    join(dir, 'src', 'flan-system'), {
      recursive: true,
      filter:    (path) => !path.endsWith('.md')
    });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/**
 * Runs the command on the test's directory.
 *
 * @returns {{ status: ?number, stdout: string }} The outcome.
 */
function run() {
  return spawnSync(execPath, [join(TESTER_DIR, 'lint', 'check-links.js'), '.'],
    { cwd: dir, encoding: 'utf-8' });
}

/**
 * Runs the command with a Markdown file of some links.
 *
 * @param {...string} links What each links to.
 * @returns {Array<string>} The problems, each without the file and the line.
 */
function problemsWith(...links) {
  writeFileSync(join(dir, 'x.md'),
    ['# A title', ...links.map((link) => `[x](${link})`)].join('\n\n'));

  return run().stdout.split('\n').slice(0, -2)
    .map((line) => line.replace(/^FAIL x\.md:\d+: /, ''));
}

describe('a link to system Flan', () => {
  test('is to a file, or to an entry or a section of its page', () => {
    expect(problemsWith(
      VAT, `${VAT}#init`, `${VAT}#methods`, '#a-title',
      'src/flan-system/core/tty.flan#resolvepalette',
      'src/flan-system/skeletons/core/tty.flan#modeof',
      'src/flan-system/ttyPolicy.flan#depthof'
    )).toStrictEqual([]);
  });

  test.each`
    link                                            | problem
    ${'src/flan-system/nope.flan#x'}                | ${'no such file or directory'}
    ${`${VAT}#nope`}                                | ${`the reference has no entry \`#nope\` for what \`${VAT}\` declares`}
    ${'src/flan-system/core/tty.flan#modeof'}       | ${'the reference has no entry `#modeof` for what `src/flan-system/core/tty.flan` declares'}
    ${'src/flan-system/programs/fviMain.flan#x'}    | ${'anchor on a file which the reference is not made from'}
    ${'out/flan-js/bin/fvi.js#x'}                   | ${'anchor on a file which is neither Markdown nor Flan'}
  `('is a problem, for `$link`', ({ link, problem }) => {
    expect(problemsWith(link)).toStrictEqual([`\`${link}\`: ${problem}`]);
  });
});

test('reports a link in a doc comment at its place', () => {
  const path  = join(dir, VAT);
  const lines = readFileSync(path, 'utf-8').split('\n');
  const index = lines.findIndex((line) => line.includes('](#init)'));

  lines[index] = lines[index].replace('#init', '#nope');
  writeFileSync(path, lines.join('\n'));

  const { status, stdout } = run();

  expect(status).toBe(1);
  expect(stdout.split('\n')[0]).toBe(`FAIL ${VAT}:${index + 1}: \`#nope\`: `
    + `the reference has no entry \`#nope\` for what \`${VAT}\` declares`);
});

test('reports that it did not check them, if they cannot be read', () => {
  writeFileSync(join(dir, VAT), 'export fn');

  const { status, stdout } = run();

  expect(status).toBe(1);
  expect(stdout.split('\n').slice(0, -2)).toStrictEqual([
    expect.stringMatching(/^FAIL The links .* were not checked: /)
  ]);
});
