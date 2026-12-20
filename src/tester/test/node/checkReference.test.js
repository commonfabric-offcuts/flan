/**
 * Runs `check-reference.js` as a command, over the built JS tree, in a project
 * directory of its own.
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

/** The skeletons, which the built trees lack. */
const SKELETONS_DIR = join(
  TESTER_DIR, '..', '..', 'src', 'flan-system', 'skeletons', 'core');

/** What each function's body is in a skeleton, between its braces. */
const THROW = 'throw #core.DocSkeleton@1 {}';

/** The project directory of the running test. */
let dir = '';

/** The directory of the skeletons in it. */
let skeletonsDir = '';

beforeEach(() => {
  dir          = mkdtempSync(join(tmpdir(), 'flan-reference-'));
  skeletonsDir = join(dir, 'src', 'flan-system', 'skeletons', 'core');
  mkdirSync(join(dir, 'out'));
  symlinkSync(join(TESTER_DIR, '..', 'flan-js'), join(dir, 'out', 'flan-js'));

  // Each source must have its own, so a test changes just the ones it is about.
  cpSync(SKELETONS_DIR, skeletonsDir, { recursive: true });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/**
 * Writes a skeleton into the test's directory.
 *
 * @param {string} name The name of its source.
 * @param {string} text Its text, after the module's doc comment.
 * @param {string} [doc] The doc comment.
 */
function writeSkeleton(name, text, doc = '---\nA module.\n---\n\n') {
  const path = join(skeletonsDir, `${name}.flan`);

  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${doc}${text}`);
}

/**
 * Runs the command on the test's directory.
 *
 * @param {...string} args The arguments before the directory.
 * @returns {{ status: ?number, stdout: string, stderr: string }} The outcome.
 */
function run(...args) {
  return spawnSync(execPath,
    [join(TESTER_DIR, 'lint', 'check-reference.js'), ...args, '.'],
    { cwd: dir, encoding: 'utf-8' });
}

/** What the command gives for a project in which all is well. */
const GOOD = {
  status: 0,
  stdout: expect.stringMatching(
    /^Reference: \d+ namespace\(s\) and \d+ class\(es\); 0 problem\(s\)\.\n$/)
};

test('reports nothing in the project as it is', () => {
  expect(run()).toMatchObject(GOOD);
});

describe('with a skeleton', () => {
  const body       = `{ ${THROW} }`;
  const locationOf =
    `---\nAn l.\n---\nexport fn locationOf(-, ?-) :: void ${body}\n`;
  const messageOf  =
    `---\nAn m.\n---\nexport fn messageOf(-) :: void ${body}\n`;

  test('takes one which declares what is built in', () => {
    writeSkeleton('errors', `${locationOf}\n${messageOf}`);
    expect(run()).toMatchObject(GOOD);
  });

  test('reports one which differs from the implementation', () => {
    writeSkeleton('errors', locationOf.replace(', ?-', ''));

    const { status, stdout } = run();

    expect(status).toBe(1);
    expect(stdout.split('\n')).toStrictEqual([
      'FAIL `core:errors`: The skeleton declares `locationOf()` with the '
        + 'arguments `(-)`; the built-in function takes `(-, ?-)`.',
      'FAIL `core:errors`: The skeleton must declare `messageOf`, which is '
        + 'built in.',
      ''
    ]);
  });

  test('reports a source which needs one, and has none', () => {
    rmSync(join(skeletonsDir, 'intrinsics.flan'));
    rmSync(join(skeletonsDir, 'tty.flan'));
    expect(run()).toMatchObject({
      status: 1,
      stdout: 'FAIL `core:intrinsics`: The source must have a skeleton, '
        + '`intrinsics.flan`.\n'
        + 'FAIL `core:tty`: The source must have a skeleton, `tty.flan`.\n'
    });
  });

  test('reports a constant whose guard does not accept it', () => {
    const path = join(skeletonsDir, 'dataFormats.flan');

    writeFileSync(path, readFileSync(path, 'utf-8')
      .replace('const json :: ValueFormat', 'const json :: StringFormat'));
    expect(run()).toMatchObject({
      status: 1,
      stdout: 'FAIL `core:dataFormats`: The guard `StringFormat` of `json` '
        + 'must accept the built-in member, which is of class `ValueFormat`.\n'
    });
  });

  test('reports a syntax error, by the skeleton\'s file', () => {
    writeSkeleton('errors', 'export fn');

    const { status, stdout } = run();

    expect(status).toBe(1);
    expect(stdout).toMatch(
      /^FAIL src\/flan-system\/skeletons\/core\/errors\.flan:5:10: [^\n]*\n$/);
  });
});

describe('with the skeletons of classes', () => {
  beforeEach(() => {
    rmSync(join(skeletonsDir, 'base'), { recursive: true });
    rmSync(join(skeletonsDir, 'base.flan'));
  });

  const nullClass = '---\nA null.\n---\nexport final class Null extends Value {}\n';

  test('reports each class which has none', () => {
    writeSkeleton('base', '// A skeleton.\n');
    writeSkeleton('base/Null', nullClass, '');

    const { status, stdout } = run();

    expect(status).toBe(1);
    expect(stdout).toContain('FAIL `core:base`: The class `String` must have a '
      + 'skeleton, `base/String.flan`.\n');
    expect(stdout).not.toContain('`Null`');
  });

  test('reports one which differs, and one of no class', () => {
    writeSkeleton('base', '// A skeleton.\n');
    writeSkeleton('base/Null', nullClass.replace('final ', ''), '');
    writeSkeleton('base/Nope', nullClass.replace('Null', 'Nope'), '');

    const { status, stdout } = run();

    expect(status).toBe(1);
    expect(stdout).toContain('FAIL `core:base`: Cannot have a skeleton of the '
      + 'class `Nope`: it has no such class.\n'
      + 'FAIL `core:base`: The skeleton must declare `Null` as `final`.\n');
  });

  test('reports classes whose source has no skeleton', () => {
    writeSkeleton('base/Null', nullClass, '');

    const { status, stdout } = run();

    expect(status).toBe(1);
    expect(stdout).toContain('FAIL `core:base`: The source must have a '
      + 'skeleton, `base.flan`.\n');
  });
});

test('reports a usage problem', () => {
  expect(run('x')).toMatchObject({ status: 2 });
});
