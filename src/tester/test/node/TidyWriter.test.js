import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  rmSync, statSync, writeFileSync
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
  writeFileSync(join(dir, 'a', 'a-1', 'main.case.txt'), 'old');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const read = (...path) => readFileSync(join(dir, 'a', 'a-1', ...path), 'utf-8');

/**
 * Makes a plan which moves files out of `a/a-1/main.case.txt`.
 *
 * @param {object} files The files' texts, by name.
 * @returns {TidyPlan} The plan.
 */
function planOut(files) {
  return new TidyPlan('a/a-1/main.case.txt', {
    movedOut:       Object.keys(files),
    text:           'new',
    directoryFiles: Object.entries(files)
      .map(([name, text]) => ({ path: `a/a-1/${name}`, text }))
  });
}

describe('carryOut()', () => {
  test('keeps the case file\'s mode, and leaves nothing else beside it', () => {
    chmodSync(join(dir, 'a', 'a-1', 'main.case.txt'), 0o600);
    new TidyWriter(dir).carryOut(planOut({ 'f.fval': '1\n2\n' }));

    expect(read('main.case.txt')).toBe('new');
    expect(read('f.fval')).toBe('1\n2\n');
    expect(statSync(join(dir, 'a', 'a-1', 'main.case.txt')).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(dir, 'a', 'a-1')).sort())
      .toEqual(['f.fval', 'main.case.txt']);
  });

  test('takes an identical file which is there already as moved', () => {
    writeFileSync(join(dir, 'a', 'a-1', 'f.fval'), '1\n2\n');
    new TidyWriter(dir).carryOut(planOut({ 'f.fval': '1\n2\n' }));

    expect(read('main.case.txt')).toBe('new');
  });

  test('does not write over another file', () => {
    writeFileSync(join(dir, 'a', 'a-1', 'f.fval'), 'precious');

    expect(() => new TidyWriter(dir).carryOut(planOut({ 'f.fval': '1\n' })))
      .toThrow('a/a-1/f.fval: ');
    expect(read('f.fval')).toBe('precious');
    expect(read('main.case.txt')).toBe('old');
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
    expect(read('main.case.txt')).toBe(allThere ? 'new' : 'old');
  });

  test('removes the files which move in, and no others', () => {
    writeFileSync(join(dir, 'a', 'a-1', 'f.fval'), '1\n');
    writeFileSync(join(dir, 'a', 'a-1', 'g.fval'), '2\n');
    new TidyWriter(dir).carryOut(new TidyPlan('a/a-1/main.case.txt', {
      movedIn:        ['f.fval'],
      text:           'new',
      directoryFiles: [{ path: 'a/a-1/g.fval', text: '2\n' }]
    }));

    expect(read('main.case.txt')).toBe('new');
    expect(readdirSync(join(dir, 'a', 'a-1')).sort())
      .toEqual(['g.fval', 'main.case.txt']);
  });

  test('leaves no temporary file if the case file cannot be replaced', () => {
    // A file cannot be renamed to where there is a directory.
    rmSync(join(dir, 'a', 'a-1', 'main.case.txt'));
    mkdirSync(join(dir, 'a', 'a-1', 'main.case.txt'));

    expect(() => new TidyWriter(dir).carryOut(planOut({ 'f.fval': '1\n' })))
      .toThrow('a/a-1/main.case.txt: ');
    expect(readdirSync(join(dir, 'a', 'a-1')).sort())
      .toEqual(['f.fval', 'main.case.txt']);
  });

  test('does not write over a temporary file which was left behind', () => {
    const plan = planOut({ 'f.fval': '1\n' });

    writeFileSync(join(dir, plan.temporaryPath), 'left');

    expect(() => new TidyWriter(dir).carryOut(plan))
      .toThrow('a/a-1/main.case.txt: ');
    expect(readFileSync(join(dir, plan.temporaryPath), 'utf-8')).toBe('left');
    expect(read('main.case.txt')).toBe('old');
  });

  describe('from a single file to a directory', () => {
    const plan = new TidyPlan('a/a-2.case.txt', {
      movedOut:       ['f.fval'],
      text:           'new',
      directoryFiles: [{ path: 'a/a-2/f.fval', text: '1\n' }]
    });

    beforeEach(() => {
      writeFileSync(join(dir, 'a', 'a-2.case.txt'), 'single');
      chmodSync(join(dir, 'a', 'a-2.case.txt'), 0o600);
    });

    test.each`
      what                                     | setUp
      ${'when there is no directory'}          | ${() => null}
      ${'when there is already an empty one'}  | ${() => mkdirSync(join(dir, 'a', 'a-2'))}
    `('moves the case file, with its mode, $what', ({ setUp }) => {
      setUp();
      new TidyWriter(dir).carryOut(plan);

      expect(readdirSync(join(dir, 'a')).sort()).toEqual(['a-1', 'a-2']);
      expect(readdirSync(join(dir, 'a', 'a-2')).sort())
        .toEqual(['f.fval', 'main.case.txt']);
      expect(read('..', 'a-2', 'main.case.txt')).toBe('new');
      expect(statSync(join(dir, 'a', 'a-2', 'main.case.txt')).mode & 0o777)
        .toBe(0o600);
    });

    test('does not write over another case file', () => {
      mkdirSync(join(dir, 'a', 'a-2'));
      writeFileSync(join(dir, 'a', 'a-2', 'main.case.txt'), 'precious');

      expect(() => new TidyWriter(dir).carryOut(plan))
        .toThrow('a/a-2.case.txt: Cannot tidy this: there is another file');
      expect(read('..', 'a-2.case.txt')).toBe('single');
      expect(read('..', 'a-2', 'main.case.txt')).toBe('precious');
      expect(existsSync(join(dir, 'a', 'a-2', 'f.fval'))).toBe(false);
    });
  });

  describe('from a directory to a single file', () => {
    const plan = new TidyPlan('a/a-1/main.case.txt', { text: 'old' });

    test('moves the case file, and removes the directory', () => {
      new TidyWriter(dir).carryOut(plan);

      expect(readdirSync(join(dir, 'a'))).toEqual(['a-1.case.txt']);
      expect(read('..', 'a-1.case.txt')).toBe('old');
    });

    test('leaves a directory which holds a file the suite passes over', () => {
      writeFileSync(join(dir, 'a', 'a-1', '.DS_Store'), 'x');
      new TidyWriter(dir).carryOut(plan);

      expect(read('..', 'a-1.case.txt')).toBe('old');
      expect(readdirSync(join(dir, 'a', 'a-1'))).toEqual(['.DS_Store']);
    });

    test('does not write over another case file', () => {
      writeFileSync(join(dir, 'a', 'a-1.case.txt'), 'precious');

      expect(() => new TidyWriter(dir).carryOut(plan))
        .toThrow('a/a-1/main.case.txt: Cannot tidy this: there is another file');
      expect(read('..', 'a-1.case.txt')).toBe('precious');
      expect(read('main.case.txt')).toBe('old');
    });
  });

  test('changes nothing for a plan which changes nothing', () => {
    writeFileSync(join(dir, 'a', 'a-2.case.txt'), 'single');
    new TidyWriter(dir)
      .carryOut(new TidyPlan('a/a-2.case.txt', { text: 'single' }));

    expect(readdirSync(join(dir, 'a')).sort()).toEqual(['a-1', 'a-2.case.txt']);
  });
});
