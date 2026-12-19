import {
  chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync,
  statSync, writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { TidyPlan } from 'flan-tester/conformance/TidyPlan.js';
import { TidyWriter } from 'flan-tester/conformance/TidyWriter.js';

/** The directory of the running test. */
let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'flan-tidy-'));
  mkdirSync(join(dir, 'a', 'a-1'), { recursive: true });
  writeFileSync(join(dir, 'a', 'a-1', 'main.txt'), 'old');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const read = (...path) => readFileSync(join(dir, 'a', 'a-1', ...path), 'utf-8');

/**
 * Makes a plan which moves files out of `a/a-1/main.txt`.
 *
 * @param {object} files The files' texts, by name.
 * @returns {TidyPlan} The plan.
 */
function planOut(files) {
  return new TidyPlan('a/a-1/main.txt', {
    movedOut:       Object.keys(files),
    text:           'new',
    directoryFiles: Object.entries(files)
      .map(([name, text]) => ({ path: `a/a-1/${name}`, text }))
  });
}

describe('carryOut()', () => {
  test('keeps the case file\'s mode, and leaves nothing else beside it', () => {
    chmodSync(join(dir, 'a', 'a-1', 'main.txt'), 0o600);
    new TidyWriter(dir).carryOut(planOut({ 'f.fval': '1\n2\n' }));

    expect(read('main.txt')).toBe('new');
    expect(read('f.fval')).toBe('1\n2\n');
    expect(statSync(join(dir, 'a', 'a-1', 'main.txt')).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(dir, 'a', 'a-1')).sort())
      .toEqual(['f.fval', 'main.txt']);
  });

  test('takes an identical file which is there already as moved', () => {
    writeFileSync(join(dir, 'a', 'a-1', 'f.fval'), '1\n2\n');
    new TidyWriter(dir).carryOut(planOut({ 'f.fval': '1\n2\n' }));

    expect(read('main.txt')).toBe('new');
  });

  test('does not write over another file', () => {
    writeFileSync(join(dir, 'a', 'a-1', 'f.fval'), 'precious');

    expect(() => new TidyWriter(dir).carryOut(planOut({ 'f.fval': '1\n' })))
      .toThrow('a/a-1/f.fval: ');
    expect(read('f.fval')).toBe('precious');
    expect(read('main.txt')).toBe('old');
  });

  test('loses nothing to a file system which takes two names for one', () => {
    // Which of these names are the same is up to the file system. Their texts
    // are the same, so that only the names can tell them apart.
    const names = ['f.fval', 'F.fval', 'caf\u00e9.fval', 'cafe\u0301.fval'];
    const plan  = planOut(Object.fromEntries(names.map((n) => [n, '1\n'])));
    let   error = null;

    try {
      new TidyWriter(dir).carryOut(plan);
    } catch (e) {
      error = e;
    }

    const allThere =
      readdirSync(join(dir, 'a', 'a-1')).length === (names.length + 1);

    expect(error === null).toBe(allThere);
    expect(read('main.txt')).toBe(allThere ? 'new' : 'old');
  });

  test('removes the files which move in, and no others', () => {
    writeFileSync(join(dir, 'a', 'a-1', 'f.fval'), '1\n');
    writeFileSync(join(dir, 'a', 'a-1', 'g.fval'), '2\n');
    new TidyWriter(dir).carryOut(
      new TidyPlan('a/a-1/main.txt', { movedIn: ['f.fval'], text: 'new' }));

    expect(read('main.txt')).toBe('new');
    expect(readdirSync(join(dir, 'a', 'a-1')).sort())
      .toEqual(['g.fval', 'main.txt']);
  });

  test('leaves no temporary file if the case file cannot be replaced', () => {
    // A file cannot be renamed to where there is a directory.
    rmSync(join(dir, 'a', 'a-1', 'main.txt'));
    mkdirSync(join(dir, 'a', 'a-1', 'main.txt'));

    expect(() => new TidyWriter(dir).carryOut(planOut({ 'f.fval': '1\n' })))
      .toThrow('a/a-1/main.txt: ');
    expect(readdirSync(join(dir, 'a', 'a-1')).sort())
      .toEqual(['f.fval', 'main.txt']);
  });

  test('does not write over a temporary file which was left behind', () => {
    const plan = planOut({ 'f.fval': '1\n' });

    writeFileSync(join(dir, plan.temporaryPath), 'left');

    expect(() => new TidyWriter(dir).carryOut(plan))
      .toThrow('a/a-1/main.txt: ');
    expect(readFileSync(join(dir, plan.temporaryPath), 'utf-8')).toBe('left');
    expect(read('main.txt')).toBe('old');
  });
});
