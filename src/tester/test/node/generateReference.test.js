/**
 * Runs `generate-reference.js` as a command, over the built JS tree, in a
 * project directory of its own. What the pages hold is
 * `ReferenceRenderer.test.js`'s to test.
 */

import { spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync,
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

/** The directory of the reference in it. */
let referenceDir = '';

beforeEach(() => {
  dir          = mkdtempSync(join(tmpdir(), 'flan-reference-'));
  referenceDir = join(dir, 'docs', 'reference');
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

describe('with a skeleton', () => {
  const body       = `{ ${THROW} }`;
  const locationOf =
    `---\nAn l.\n---\nexport fn locationOf(-, ?-) :: void ${body}\n`;
  const messageOf  =
    `---\nAn m.\n---\nexport fn messageOf(-) :: void ${body}\n`;

  test('writes its page, and lists it', () => {
    writeSkeleton('errors', `${locationOf}\n${messageOf}`);

    expect(run()).toMatchObject({ status: 0, stdout: '' });
    expect(existsSync(join(referenceDir, 'core', 'errors.md'))).toBe(true);

    const index = readFileSync(join(referenceDir, 'README.md'), 'utf-8');

    expect(index).toContain('* [`core:errors`](./core/errors.md): A module.');
    expect(index).not.toContain('* `core:errors`');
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
    expect(existsSync(referenceDir)).toBe(false);
  });

  test('puts one beside a module on the module\'s page', () => {
    expect(run()).toMatchObject({ status: 0, stdout: '' });

    const page = readFileSync(join(referenceDir, 'core', 'tty.md'), 'utf-8');

    expect([...page.matchAll(/^### `(\w+)/gm)].map((m) => m[1])).toStrictEqual(
      ['defaultPalettes', 'modeOf', 'overlayPalette', 'resolvePalette']);
  });

  test('reports a source which needs one, and has none', () => {
    rmSync(join(skeletonsDir, 'intrinsics.flan'));
    rmSync(join(skeletonsDir, 'tty.flan'));
    expect(run()).toMatchObject({
      status: 1,
      stdout: 'FAIL `core:intrinsics`: A skeleton must declare what is built '
        + 'in: `intrinsics`.\n'
        + 'FAIL `core:tty`: A skeleton must declare what is built in beside '
        + 'the module: `defaultPalettes`, `modeOf`.\n'
    });
  });

  test('reports a constant whose methods it does not declare', () => {
    const path = join(skeletonsDir, 'dataFormats.flan');

    writeFileSync(path, readFileSync(path, 'utf-8')
      .replace('const json :: ValueFormat', 'const json :: Pickle')
      .replace('const jsonc :: ValueFormat', 'const jsonc :: StringFormat')
      .replace('unused :split', 'unused split'));

    const { status, stdout } = run();

    expect(status).toBe(1);
    expect(stdout.split('\n')).toStrictEqual([
      'FAIL `core:dataFormats`: The guard of `json` in a skeleton must be a '
        + 'class which the skeleton declares, under `Pickle`, with the methods '
        + 'it has beyond that one\'s: `parse`, `reader`, `readToEnd`, and '
        + '`write`.',
      'FAIL `core:dataFormats`: The skeleton declares the method `reader` of '
        + '`StringFormat` with the arguments `(-, ?-)`; the built-in '
        + 'method takes `(-)` (for `jsonc`).',
      'FAIL `core:dataFormats`: The skeleton must declare the method `write` '
        + 'of `StringFormat`, which is built in (for `jsonc`).',
      'FAIL `core:dataFormats`: The skeleton declares the method `reader` of '
        + '`StringFormat` with the arguments `(-, ?-)`; the built-in '
        + 'method takes `(-, split: ?-)` (for `string`).',
      ''
    ]);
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

  test('writes a page for each, and names the classes which have none', () => {
    writeSkeleton('base', '// A skeleton.\n');
    writeSkeleton('base/Null', nullClass, '');

    expect(run()).toMatchObject({ status: 0, stdout: '' });

    const page = readFileSync(join(referenceDir, 'core', 'base.md'), 'utf-8');

    expect(page).toContain('* [`Null`](./base/Null.md): A null.');
    expect(page).toContain('* `String`');
    expect(page).not.toContain('* `Null`');
    expect(existsSync(join(referenceDir, 'core', 'base', 'Null.md'))).toBe(true);
  });

  test('reports one which differs, and one of no class', () => {
    writeSkeleton('base', '// A skeleton.\n');
    writeSkeleton('base/Null', nullClass.replace('final ', ''), '');
    writeSkeleton('base/Nope', nullClass.replace('Null', 'Nope'), '');

    expect(run()).toMatchObject({
      status: 1,
      stdout: 'FAIL `core:base`: Cannot have a skeleton of the class `Nope`: '
        + 'it has no such class.\n'
        + 'FAIL `core:base`: The skeleton must declare `Null` as `final`.\n'
    });
  });

  test('reports classes whose source has no skeleton', () => {
    writeSkeleton('base/Null', nullClass, '');

    expect(run()).toMatchObject({
      status: 1,
      stdout: 'FAIL `core:base`: Cannot have skeletons of classes without one '
        + 'of the source, `base.flan`.\n'
    });
  });
});

test('reports a usage problem', () => {
  expect(run('x')).toMatchObject({ status: 2 });
});
